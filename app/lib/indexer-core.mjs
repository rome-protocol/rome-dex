// indexer-core.mjs: the pure parser behind the DEX indexer. No network, no database.
//
// parseDexTx turns one jsonParsed Solana transaction into the `actions` rows of one pool: swap, add_liquidity,
// remove_liquidity and create_pool, on both lanes. The columns are the ones Civitas reads (the Civitas rome_dex reader).
//
// Reading a transaction:
//  - A DEX instruction is any instruction of the dex program. The Solana lane calls it at the top level; the EVM lane
//    reaches it as an inner (CPI) instruction of a Rome EVM program instruction. ix_index is its ordinal among the
//    transaction's DEX instructions in execution order (top-level instruction first, then its inner ones), 0, 1, ...
//  - The tag byte is the dex program's SwapInstruction tag (program/src/instruction.rs): 1 and 6 swap, 2 and 4 add
//    liquidity, 3 and 5 remove liquidity, 7 create pool. The other tags are admin calls and make no row.
//  - Amounts are what each DEX instruction's own inner token transfers moved into and out of the pool's two vaults.
//    For a vault the instruction paid into, when it is the only DEX instruction on the pool and no other transfer in
//    the transaction touched a vault, the vault's observed increase is used instead if it is no more than the
//    transfer (a Token-2022 transfer fee shrinks it). If the RPC sends no call depth, a lone instruction falls back to
//    the vault change over the whole transaction.
//  - Solana lane trader: the wallet that owns the tokens (the instruction's user transfer authority, the creator for a
//    pool creation). EVM lane trader: the EVM sender, with the EVM transaction hash as rubicon_tx_hash (romeEvmTx.mjs).
//    A Rome EVM instruction that keeps its transaction in a holder account gives the hash and the chain id only. The sender is
//    then the one the program logged (old builds do), else the row carries needsSender and the caller fills the trader from
//    the chain's EVM RPC (indexer/sync.mjs, pools.mjs createSenderLookup). A signed transaction whose signature cannot be
//    recovered carries noSender: the structure itself has no sender, and the caller records the action as unresolved.
//    A wallet-authorized transaction (no signature in the body) has its sender derived here from the Ed25519 verifier
//    instruction at index 0, as the program does (romeEvmTx.mjs ed25519Sender).
//  - A keeper fill: the orders program's Execute makes the dex swap with the order's PDA as the transfer authority (invoke_signed), so account 2
//    never signs the transaction. The row is the order owner's: the owner of the swap's destination account, which the orders program pins to the
//    order's owner (processor.rs Execute). It is a plain swap row (the table has no column that marks an order fill, and Civitas reads kind = swap).
//    An Execute from any other program, or one whose destination owner is not in the transaction, is left out as before.
import { b58decode } from "./base58.mjs";
import { ED25519_PROGRAM, decodeRomeEvmIx, ed25519Sender } from "./romeEvmTx.mjs";

export { b58decode };

// SwapInstruction tags of the dex program (program/src/instruction.rs, SwapInstruction::unpack).
export const KIND_BY_TAG = Object.freeze({
  1: "swap", // Swap, exact in
  6: "swap", // SwapExactOut
  2: "add_liquidity", // DepositAllTokenTypes
  4: "add_liquidity", // DepositSingleTokenTypeExactAmountIn
  3: "remove_liquidity", // WithdrawAllTokenTypes
  5: "remove_liquidity", // WithdrawSingleTokenTypeExactAmountOut
  7: "create_pool", // CreatePool
});

// What a program's instructions look like to the parser: the tag byte's kind, and where the pool, the trader, the swap's destination and the
// pool-token account sit among an instruction's accounts. The dex program's (the doc comments in program/src/instruction.rs) is the default.
export const DEX_SPEC = Object.freeze({
  kindByTag: KIND_BY_TAG,
  traderAt: { swap: 2, add_liquidity: 2, remove_liquidity: 2, create_pool: 0 },
  destinationAt: 6, // the swap's destination token account
  poolAt: { swap: 0, add_liquidity: 0, remove_liquidity: 0, create_pool: 1 },
  // The account holding the pool tokens the user receives (add, create) or gives up (remove).
  lpAt: { 2: 8, 4: 7, 3: 4, 5: 4, 7: 8 },
  skipEmpty: false,
});

// The concentrated program (clmm/src/instruction.rs): 7 Swap [pool, authority, user_src, user_dst, vault_0, vault_1, ...], 3 IncreaseLiquidity and 4 DecreaseLiquidity
// [pool, position, owner, owner_ata_0, owner_ata_1, vault_0, vault_1, ...]. A position is an account, not a pool token, so there is no pool-token account, and a
// DecreaseLiquidity of zero (the fee "poke") moves nothing: it makes no row. The pool's token 0 and 1 are the row's A and B (vaultA = vault_0).
export const CLMM_SPEC = Object.freeze({
  kindByTag: Object.freeze({ 7: "swap", 3: "add_liquidity", 4: "remove_liquidity" }),
  traderAt: { swap: 1, add_liquidity: 2, remove_liquidity: 2 },
  destinationAt: 3,
  poolAt: { swap: 0, add_liquidity: 0, remove_liquidity: 0 },
  lpAt: {},
  skipEmpty: true,
});

// Instructions of these programs are checked by the runtime before the program runs and write no log line, so they do not
// count among the top-level "Program X invoke [1]" lines.
const PRECOMPILES = new Set([ED25519_PROGRAM, "KeccakSecp256k11111111111111111111111111111", "Secp256r1SigVerify1111111111111111111111111"]);

/**
 * The EVM sender the Rome EVM program logged for its top-level instruction number `topIndex` ("Program log: from <20 bytes hex>",
 * written right after "Program log: Init" once the transaction is read; only builds with verbose logs write it, Hadrian's old ones
 * do). The line counts only when the Rome EVM program itself wrote it at the top of the call stack, never a program it called,
 * and only as the one line straight after Init, so no text from inside the call can pose as it. Precompile instructions write no
 * "invoke [1]" line, so the instruction's place among the logged ones is its index less the precompiles before it. Null when there is none.
 */
function senderFromLogs(logs, topIndex, romeEvm, instructions) {
  const wanted = instructions.slice(0, topIndex).filter((ix) => !PRECOMPILES.has(ix.programId)).length;
  let top = -1; // the top-level (logged) instruction the line sits in
  const stack = [];
  const found = [];
  let previous = "";
  for (const line of logs ?? []) {
    const after = previous;
    previous = line;
    const call = /^Program (\S+) invoke \[(\d+)\]$/.exec(line);
    if (call) { stack.length = Number(call[2]) - 1; stack.push(call[1]); if (stack.length === 1) top++; continue; }
    if (/^Program \S+ (success|failed: .*)$/.test(line)) { stack.pop(); continue; }
    const m = /^Program log: from ([0-9a-f]{40})$/.exec(line);
    if (m && top === wanted && stack.length === 1 && stack[0] === romeEvm && after === "Program log: Init") found.push("0x" + m[1]);
  }
  return found.length === 1 ? found[0] : null;
}

const keyOf = (k) => (typeof k === "string" ? k : k.pubkey);

/**
 * The account the Rome EVM program takes as the Solana signer of an instruction (State::signer): the one account of the
 * instruction that is both a signer and writable. Null when there is not exactly one (the program refuses that too).
 */
export function writableSigner(ix, accountKeys) {
  const flags = new Map(accountKeys.filter((k) => typeof k !== "string").map((k) => [k.pubkey, k]));
  const hits = new Set((ix.accounts ?? []).filter((a) => flags.get(a)?.signer && flags.get(a)?.writable));
  return hits.size === 1 ? [...hits][0] : null;
}

/** Every instruction of the dex program in execution order, with where it sits. */
function dexInstructions(t, program) {
  const top = t.transaction.message.instructions;
  const groups = new Map((t.meta?.innerInstructions ?? []).map((g) => [g.index, g.instructions]));
  const out = [];
  top.forEach((ix, topIndex) => {
    const inner = groups.get(topIndex) ?? [];
    // The inner instructions of a top-level dex instruction are all its own.
    if (ix.programId === program) out.push({ ix, topIndex, parentProgram: null, children: inner, ordinal: out.length });
    inner.forEach((child, pos) => {
      if (child.programId !== program) return;
      // The inner token instructions this one made: the ones after it that sit deeper in the call stack.
      let children = null;
      if (child.stackHeight != null) {
        children = [];
        for (let k = pos + 1; k < inner.length; k++) {
          if (inner[k].stackHeight == null || inner[k].stackHeight <= child.stackHeight) break;
          children.push(inner[k]);
        }
      }
      out.push({ ix: child, topIndex, parentProgram: top[topIndex].programId, parentIx: top[topIndex], children, ordinal: out.length });
    });
  });
  return out;
}

const spl = (ix) => ix.parsed && (ix.program === "spl-token" || ix.program === "spl-token-2022") ? ix.parsed : null;
const amountOf = (info) => BigInt(info.amount ?? info.tokenAmount?.amount ?? 0);

/**
 * What an instruction's own token instructions did to the two vaults and to the pool token supply. Pool tokens count
 * only when minted to or burned from the user's pool token account (lpAccount), and only of the pool's own mint.
 */
function movedByChildren(children, vaultA, vaultB, lpAccount, poolMint) {
  const r = { dA: 0n, dB: 0n, minted: 0n, burned: 0n };
  for (const ix of children) {
    const p = spl(ix);
    if (!p) continue;
    const info = p.info ?? {};
    if (p.type === "transfer" || p.type === "transferChecked") {
      const n = amountOf(info);
      if (info.destination === vaultA) r.dA += n;
      if (info.source === vaultA) r.dA -= n;
      if (info.destination === vaultB) r.dB += n;
      if (info.source === vaultB) r.dB -= n;
    } else if (p.type === "mintTo" || p.type === "mintToChecked" || p.type === "burn" || p.type === "burnChecked") {
      if (lpAccount !== undefined && info.account !== lpAccount) continue;
      if (info.mint !== undefined && poolMint !== undefined && info.mint !== poolMint) continue;
      if (p.type.startsWith("mint")) r.minted += amountOf(info);
      else r.burned += amountOf(info);
    }
  }
  return r;
}

/** True when a token transfer that is none of `children` moves tokens into or out of a vault. */
function vaultTouchedOutside(t, children, vaultA, vaultB) {
  const own = new Set(children);
  const all = [...t.transaction.message.instructions, ...(t.meta?.innerInstructions ?? []).flatMap((g) => g.instructions)];
  return all.some((ix) => {
    if (own.has(ix)) return false;
    const p = spl(ix);
    if (!p || (p.type !== "transfer" && p.type !== "transferChecked")) return false;
    const info = p.info ?? {};
    return [info.source, info.destination].some((a) => a === vaultA || a === vaultB);
  });
}

/** The wallet that owns a token account, from the transaction's own token balances (the RPC names each account's owner); null when the account is not there. */
function destinationOwner(account, keys, balances) {
  const index = account === undefined ? -1 : keys.indexOf(account);
  const owner = index < 0 ? undefined : balances.find((b) => b.accountIndex === index)?.owner;
  return typeof owner === "string" && owner ? owner : null;
}

const balanceOf = (list, index) => {
  const b = list.find((x) => x.accountIndex === index);
  return b ? BigInt(b.uiTokenAmount.amount) : 0n;
};

/**
 * The rows one pool gets from one transaction.
 *
 * `problems` is for a SUCCESSFUL transaction the parser cannot turn into a correct row: the caller stops the pool there.
 * Nothing a failed transaction contains is ever a problem (anyone can land one cheaply, and it moved nothing): an
 * instruction of a failed transaction whose trader cannot be read simply makes no row. `skipped` lists successful
 * instructions left without a row on purpose (the wallet behind the call cannot be known), for the caller's log.
 * @param {any} t a transaction from getTransaction (jsonParsed, maxSupportedTransactionVersion 1)
 * @param {{ swapState: string, vaultA: string, vaultB: string, mintA: string, mintB: string }} pool
 * @param {{ program: string, romeEvm: string[], orders?: string }} chain the dex program, the Rome EVM program ids of the cluster and the chain's orders program (none: no order fill is credited to an owner)
 * @param {typeof DEX_SPEC} [spec] how the program's instructions are laid out: DEX_SPEC (the default) or CLMM_SPEC
 * @returns {{ actions: object[], problems: string[], skipped: string[] }}
 */
export function parseDexTx(t, pool, chain, spec = DEX_SPEC) {
  const { traderAt: TRADER_AT, destinationAt: DESTINATION_AT, poolAt: POOL_AT, lpAt: LP_AT } = spec;
  const actions = [];
  const problems = [];
  const skipped = [];
  const msg = t?.transaction?.message;
  if (!msg || !Array.isArray(msg.instructions)) return { actions, problems, skipped };
  const keys = msg.accountKeys.map(keyOf);
  const signers = new Set(msg.accountKeys.filter((k) => typeof k !== "string" && k.signer).map(keyOf));
  const sig = t.transaction.signatures?.[0];
  const failed = t.meta?.err != null;
  const pre = t.meta?.preTokenBalances ?? [];
  const post = t.meta?.postTokenBalances ?? [];

  // The dex instructions that belong to this pool, with their kind and tag.
  const mine = [];
  for (const e of dexInstructions(t, chain.program)) {
    const data = b58decode(e.ix.data);
    const kind = data && spec.kindByTag[data[0]];
    if (!kind) continue;
    if (e.ix.accounts?.[POOL_AT[kind]] !== pool.swapState) continue;
    mine.push({ ...e, tag: data[0], kind });
  }
  if (mine.length === 0) return { actions, problems, skipped };

  // A successful dex instruction names both vaults, so they are in the transaction. A failed one moved nothing and needs no vaults.
  const idxA = keys.indexOf(pool.vaultA);
  const idxB = keys.indexOf(pool.vaultB);
  if (!failed && (idxA < 0 || idxB < 0)) {
    return { actions, problems: [`${sig}: the pool vaults are not in the transaction`], skipped };
  }
  const txA = failed ? 0n : balanceOf(post, idxA) - balanceOf(pre, idxA);
  const txB = failed ? 0n : balanceOf(post, idxB) - balanceOf(pre, idxB);
  const single = mine.length === 1;

  for (const e of mine) {
    const where = `${sig} ix ${e.ordinal}`;
    const accounts = e.ix.accounts;
    const lane = e.parentProgram !== null && chain.romeEvm.includes(e.parentProgram) ? "evm" : "solana";
    // Something that cannot be read: a problem when the transaction succeeded, nothing when it failed.
    const unreadable = (why) => { if (!failed) problems.push(`${where}: ${why}`); };

    // Who did it.
    let trader = null;
    let rubiconTxHash = null;
    let needsSender = false;
    let evmChainId = null;
    let noSender = false;
    let unresolvedReason = null; // set when a successful action's sender cannot be determined by structure (the caller writes it to unresolved_actions)
    let expectSender = null; // a holder form's hash may be shared by another wallet's identical body: the EVM RPC's answer must be this wallet
    if (lane === "evm") {
      const decoded = decodeRomeEvmIx(b58decode(e.parentIx.data), { signature: sig, topIndex: e.topIndex, signer: writableSigner(e.parentIx, msg.accountKeys) });
      if (!decoded) {
        // A failed transaction makes no row. A successful one is a DEX action whose EVM sender the indexer cannot determine: it goes to
        // unresolved_actions and the pool never stops for it.
        if (failed) continue;
        unresolvedReason = "unreadable_instruction";
      } else {
        rubiconTxHash = decoded.hash;
        trader = decoded.sender;
        needsSender = decoded.sender === null;
        evmChainId = decoded.chainId ?? null;
        // A wallet-authorized transaction: the signer of the Ed25519 verifier instruction at index 0 (the program reads index 0).
        if (needsSender && decoded.authHash) {
          const verifier = msg.instructions[0];
          trader = verifier?.programId === ED25519_PROGRAM ? ed25519Sender(b58decode(verifier.data), decoded.authHash) : null;
          needsSender = trader === null;
        }
        // A failed transaction is not worth a lookup of its sender.
        if (needsSender && failed) continue;
        // The program may have logged the sender (a holder form, an old build): no lookup then.
        if (needsSender) {
          trader = senderFromLogs(t.meta?.logMessages, e.topIndex, e.parentProgram, msg.instructions);
          needsSender = trader === null;
        }
        // A holder form whose body is a wallet-authorized transaction is identified by the hash of a body that names no sender, so two wallets
        // that authorize identical bodies share one hash and the EVM RPC may answer with the other one. The Ed25519 verifier says who signed
        // this one: only that wallet's answer is taken.
        if (needsSender && !decoded.authHash) {
          const verifier = msg.instructions[0];
          if (verifier?.programId === ED25519_PROGRAM) expectSender = ed25519Sender(b58decode(verifier.data), decoded.hash);
        }
        // A signature that cannot be recovered (and no logged sender): no RPC can say who sent it.
        noSender = needsSender && decoded.unrecoverable === true;
        if (noSender) needsSender = false;
      }
    } else {
      trader = accounts[TRADER_AT[e.kind]] ?? null;
      if (!trader) { unreadable("no trader account"); continue; }
      // The account is only a wallet when it signed the transaction. A successful dex instruction always has its user
      // authority (or the creator) among the signers, directly or through a program's invoke_signed; anything else is a
      // program-owned account (an order's PDA, a Rome EVM external-auth PDA, a multisig vault) and not who to credit. The one exception is an orders-program fill (below):
      // it is credited to the order's owner, and for an order placed from an EVM wallet that owner is the user's Rome external-auth PDA, so the row is a Solana-lane row under a PDA (the
      // pool's volume is right; mapping the PDA to its EVM user and chain, as creatorIds does for pool creators, is a later step).
      // A failed transaction could name any wallet at account 2 for the price of a fee, so it needs the signature too.
      const orderOwner = !failed && !signers.has(trader) && e.kind === "swap" && chain.orders != null && e.parentProgram === chain.orders ? destinationOwner(accounts[DESTINATION_AT], keys, post) : null;
      if (orderOwner) {
        trader = orderOwner;
      } else if (!signers.has(trader)) {
        if (!failed) skipped.push(e.parentProgram !== null ? `${where}: called by program ${e.parentProgram} with a trader account that did not sign` : `${where}: the trader account did not sign the transaction`);
        continue;
      }
    }

    // What moved. The instruction's own token instructions say it exactly; the vault change over the whole
    // transaction covers every instruction (and any plain transfer into a vault), so it is only the fallback for an
    // instruction whose own token instructions cannot be told apart (an RPC that sends no call depth).
    let dA = null, dB = null, lp = null;
    if (!failed) {
      const lpAt = LP_AT[e.tag];
      const lpAccount = lpAt === undefined ? undefined : accounts[lpAt];
      if (e.children) {
        const m = movedByChildren(e.children, pool.vaultA, pool.vaultB, lpAccount, pool.poolMint);
        dA = m.dA; dB = m.dB;
        // The instruction's transfer amounts are gross: a Token-2022 mint with a transfer fee leaves the vault with less.
        // When this is the only dex instruction on the pool and nothing else in the transaction
        // touched a vault, the vault balance change is exactly what the vault gained or lost.
        // A vault's balance can also change without a transfer (lamports sent to the SOL vault plus syncNative, a
        // mintTo by the mint's authority), so the observed change is used only for a vault this instruction paid INTO,
        // and only when it is no more than what the instruction sent (a transfer fee shrinks it); anything else keeps
        // the instruction's own transfer amount, and a vault that pays out always does.
        if (single && !vaultTouchedOutside(t, e.children, pool.vaultA, pool.vaultB)) {
          if (m.dA > 0n && txA > 0n && txA <= m.dA) dA = txA;
          if (m.dB > 0n && txB > 0n && txB <= m.dB) dB = txB;
        }
        if (lpAt !== undefined) lp = e.kind === "remove_liquidity" ? m.burned : m.minted;
      } else if (single) {
        dA = txA; dB = txB;
        if (lpAt !== undefined) {
          const idx = keys.indexOf(lpAccount);
          const d = idx < 0 ? 0n : balanceOf(post, idx) - balanceOf(pre, idx);
          lp = e.kind === "remove_liquidity" ? -d : d;
        }
      } else {
        problems.push(`${where}: two dex instructions on one pool and no call depth to tell them apart`);
        continue;
      }
    }

    let tokenA = pool.mintA, tokenB = pool.mintB, amountA = null, amountB = null;
    if (e.kind === "swap") {
      tokenA = null; tokenB = null;
      if (!failed) {
        // The concentrated program accepts a swap that moved one vault only, or none (a dust amount the fee takes, a gap with no liquidity): no trade to show, never a reason to stop the pool.
        if (spec.skipEmpty && (dA === 0n || dB === 0n)) continue;
        if (dA > 0n && dB < 0n) { tokenA = pool.mintA; amountA = dA; tokenB = pool.mintB; amountB = -dB; }
        else if (dB > 0n && dA < 0n) { tokenA = pool.mintB; amountA = dB; tokenB = pool.mintA; amountB = -dA; }
        else { problems.push(`${where}: a swap that did not move one vault up and the other down`); continue; }
      }
    } else if (!failed) {
      const sign = e.kind === "remove_liquidity" ? -1n : 1n;
      amountA = sign * dA; amountB = sign * dB;
      if (amountA < 0n || amountB < 0n) { problems.push(`${where}: a ${e.kind} that moved a vault the wrong way`); continue; }
      if (spec.skipEmpty && amountA === 0n && amountB === 0n) continue; // a poke moved nothing: it is not an action to show
    }
    if (failed) { tokenA = null; tokenB = null; }

    actions.push({
      solana_signature: sig,
      ix_index: e.ordinal,
      slot: t.slot,
      block_time: t.blockTime,
      pool: pool.swapState,
      lane,
      kind: e.kind,
      trader,
      token_a: tokenA,
      amount_a: amountA === null ? null : amountA.toString(),
      token_b: tokenB,
      amount_b: amountB === null ? null : amountB.toString(),
      lp_amount: lp === null ? null : lp.toString(),
      rubicon_tx_hash: rubiconTxHash,
      status: failed ? "failed" : "success",
      reserve_a_after: failed ? null : balanceOf(post, idxA).toString(),
      reserve_b_after: failed ? null : balanceOf(post, idxB).toString(),
      // Not columns: for the caller. needsSender: the trader is still to be looked up from the EVM RPC of evm_program and evm_chain_id;
      // noSender: the signature cannot be recovered, so there is none to look up; expect_sender: the only wallet whose EVM RPC answer may be taken;
      // unresolved_reason: the action has no determinable sender by its structure (unreadable_instruction).
      needsSender,
      noSender,
      expect_sender: expectSender,
      unresolved_reason: unresolvedReason,
      evm_program: lane === "evm" ? e.parentProgram : null,
      evm_chain_id: evmChainId,
    });
  }
  return { actions, problems, skipped };
}
