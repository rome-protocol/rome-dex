//! Error types

use {
    num_derive::FromPrimitive,
    solana_program::{
        decode_error::DecodeError,
        msg,
        program_error::{PrintProgramError, ProgramError},
    },
    thiserror::Error,
};

/// Errors returned by the program.
#[derive(Clone, Debug, Eq, Error, FromPrimitive, PartialEq)]
pub enum SwapError {
    // 0.
    /// Account already in use.
    #[error("Swap account already in use")]
    AlreadyInUse,
    /// Program address mismatch.
    #[error("Invalid program address generated from bump seed and key")]
    InvalidProgramAddress,
    /// Input account not owned by the program address.
    #[error("Input account owner is not the program address")]
    InvalidOwner,
    /// Pool token output owned by the program address.
    #[error("Output pool account owner cannot be the program address")]
    InvalidOutputOwner,
    /// Account is not a token mint.
    #[error("Deserialized account is not an SPL Token mint")]
    ExpectedMint,

    // 5.
    /// Account is not a token account.
    #[error("Deserialized account is not an SPL Token account")]
    ExpectedAccount,
    /// Input token account is empty.
    #[error("Input token account empty")]
    EmptySupply,
    /// Pool mint has a non-zero supply.
    #[error("Pool token mint has a non-zero supply")]
    InvalidSupply,
    /// Token account has a delegate.
    #[error("Token account has a delegate")]
    InvalidDelegate,
    /// Invalid input token for the swap.
    #[error("InvalidInput")]
    InvalidInput,

    // 10.
    /// Swap token account address is wrong.
    #[error("Address of the provided swap token account is incorrect")]
    IncorrectSwapAccount,
    /// Pool mint address is wrong.
    #[error("Address of the provided pool token mint is incorrect")]
    IncorrectPoolMint,
    /// Invalid output token for the swap.
    #[error("InvalidOutput")]
    InvalidOutput,
    /// Calculation overflow or underflow.
    #[error("General calculation failure due to overflow or underflow")]
    CalculationFailure,
    /// Invalid instruction number.
    #[error("Invalid instruction")]
    InvalidInstruction,

    // 15.
    /// Swap accounts share a mint.
    #[error("Swap input token accounts have the same mint")]
    RepeatedMint,
    /// Slippage limit exceeded.
    #[error("Swap instruction exceeds desired slippage limit")]
    ExceededSlippage,
    /// Token account has a close authority.
    #[error("Token account has a close authority")]
    InvalidCloseAuthority,
    /// Pool mint has a freeze authority.
    #[error("Pool token mint has a freeze authority")]
    InvalidFreezeAuthority,
    /// Retired since SwapV2; kept so later discriminants do not shift.
    #[error("Pool fee token account incorrect")]
    IncorrectFeeAccount,

    // 20.
    /// Pool token amount yields zero trading tokens.
    #[error("Given pool token amount results in zero trading tokens")]
    ZeroTradingTokens,
    /// Fee calculation overflow, underflow or unexpected 0.
    #[error("Fee calculation failed due to overflow, underflow, or unexpected 0")]
    FeeCalculationFailure,
    /// u64 conversion overflow.
    #[error("Conversion to u64 failed with an overflow or underflow")]
    ConversionFailure,
    /// Fee violates the program's constraints.
    #[error("The provided fee does not match the program owner's constraints")]
    InvalidFee,
    /// Wrong token program for the swap.
    #[error("The provided token program does not match the token program expected by the swap")]
    IncorrectTokenProgramId,

    // 25.
    /// Curve type not allowed.
    #[error("The provided curve type is not supported by the program owner")]
    UnsupportedCurveType,
    /// Invalid curve parameters.
    #[error("The provided curve parameters are invalid")]
    InvalidCurve,
    /// Operation unsupported by this curve.
    #[error("The operation cannot be performed on the given curve")]
    UnsupportedCurveOperation,
    /// Retired with `IncorrectFeeAccount`; kept for discriminant stability.
    #[error("The pool fee account is invalid")]
    InvalidFeeAccount,
    /// Tag 0 (`Initialize`) is retired; use `CreatePool`.
    #[error("Instruction has been retired; tag 0 (Initialize) was removed — use CreatePool")]
    InstructionRetired,
    /// `fee_bps` does not match the fees.
    #[error("fee_bps does not match the fee parameters")]
    FeeBpsMismatch,
    /// Exact-out amount exceeds the LP-owned reserve (protocol fees excluded).
    #[error("Requested exact-out amount exceeds the LP-owned reserve")]
    ExceededLpReserve,

    // 32.
    /// `InitializeConfig` on an existing config (one-shot).
    #[error("Protocol config is already initialized")]
    ConfigAlreadyInitialized,
    /// ProgramData account failed verification.
    #[error("Invalid program data account")]
    InvalidProgramData,
    /// Immutable program: no upgrade authority, so config can never be initialized.
    #[error("Program is immutable — no upgrade authority to verify")]
    ImmutableProgram,
    /// `InitializeConfig` signer is not the upgrade authority.
    #[error("Signer is not the program's upgrade authority")]
    InvalidConfigAuthority,

    // 36.
    /// Config missing or not v1 (admin ops, `CollectProtocolFees`).
    #[error("Protocol config is not initialized")]
    ConfigNotInitialized,
    /// `CreatePool` with no live config (fails closed).
    #[error("Pool creation is not configured yet")]
    PoolCreationNotConfigured,
    /// `CreatePool` payer is not `config.admin` in admin-only mode.
    #[error("Pool creation is currently restricted to the admin")]
    PoolCreationRestricted,
    /// Signer is not `config.admin`.
    #[error("Signer is not the protocol admin")]
    NotAdmin,

    // 40.
    /// `AcceptAdmin` signer is not `config.pending_admin`.
    #[error("Signer is not the pending admin")]
    NotPendingAdmin,
    /// Bad `CollectProtocolFees` destination: wrong owner, wrong mint, or the vault.
    #[error("Destination account is not a valid treasury destination")]
    InvalidTreasuryDestination,
    /// Admin or treasury is the default pubkey.
    #[error("Config value cannot be the default pubkey")]
    InvalidConfigValue,
    /// Mode is not 0 or 1.
    #[error("Pool creation mode must be 0 or 1")]
    InvalidPoolCreationMode,

    // 44.
    /// `CreatePool`: vault mint differs from the pool's seed mint (address poisoning).
    #[error("Vault mint does not match the pool's seed mint")]
    VaultMintMismatch,
    /// `CreatePool`: creator source mint differs from its side's mint.
    #[error("Source account mint does not match the pool's seed mint")]
    SourceMintMismatch,
    /// `CreatePool`: vault is not the pool authority's canonical ATA.
    #[error("Vault is not the pool authority's canonical associated token account")]
    VaultNotCanonical,
    /// `CreatePool`: mint extension not on the allow-list, malformed, or unparseable.
    /// Transfer fees and a freeze authority are allowed.
    #[error("Traded mint carries an unsupported Token-2022 extension")]
    UnsupportedMintExtension,
    /// `CreatePool`: `fee_bps` is not a curated tier or `fees` is not its exact split.
    #[error("Fee tier is not curated or fees are not the tier's exact split")]
    FeeTierMismatch,

    // 49.
    /// No longer raised: the virtual LP lock keeps the effective supply at or above
    /// `MINIMUM_LP_SUPPLY`. The code stays so the numbering does not move.
    #[error("Withdrawal would leave the LP supply below the permanent minimum")]
    BelowMinimumLpSupply,

    // 50.
    /// `CreatePool`: `mint_a` is not below `mint_b` (bytewise over the 32 key bytes). Each
    /// (pair, fee tier) has one canonical pool address, so the reverse-order twin cannot be made.
    #[error("Pool mints must be in sorted order: mint A bytes below mint B bytes")]
    UnsortedMints,

    // 51.
    /// `CreatePool`: the creation fee due exceeds the max the creator signed.
    #[error("The pool creation fee is above the maximum the creator allowed")]
    CreateFeeAboveMax,
}
impl From<SwapError> for ProgramError {
    fn from(e: SwapError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
impl<T> DecodeError<T> for SwapError {
    fn type_of() -> &'static str {
        "Swap Error"
    }
}

impl PrintProgramError for SwapError {
    fn print<E>(&self)
    where
        E: 'static
            + std::error::Error
            + DecodeError<E>
            + PrintProgramError
            + num_traits::FromPrimitive,
    {
        match self {
            SwapError::AlreadyInUse => msg!("Error: Swap account already in use"),
            SwapError::InvalidProgramAddress => {
                msg!("Error: Invalid program address generated from bump seed and key")
            }
            SwapError::InvalidOwner => {
                msg!("Error: The input account owner is not the program address")
            }
            SwapError::InvalidOutputOwner => {
                msg!("Error: Output pool account owner cannot be the program address")
            }
            SwapError::ExpectedMint => msg!("Error: Deserialized account is not an SPL Token mint"),
            SwapError::ExpectedAccount => {
                msg!("Error: Deserialized account is not an SPL Token account")
            }
            SwapError::EmptySupply => msg!("Error: Input token account empty"),
            SwapError::InvalidSupply => msg!("Error: Pool token mint has a non-zero supply"),
            SwapError::RepeatedMint => msg!("Error: Swap input token accounts have the same mint"),
            SwapError::InvalidDelegate => msg!("Error: Token account has a delegate"),
            SwapError::InvalidInput => msg!("Error: InvalidInput"),
            SwapError::IncorrectSwapAccount => {
                msg!("Error: Address of the provided swap token account is incorrect")
            }
            SwapError::IncorrectPoolMint => {
                msg!("Error: Address of the provided pool token mint is incorrect")
            }
            SwapError::InvalidOutput => msg!("Error: InvalidOutput"),
            SwapError::CalculationFailure => msg!("Error: CalculationFailure"),
            SwapError::InvalidInstruction => msg!("Error: InvalidInstruction"),
            SwapError::ExceededSlippage => {
                msg!("Error: Swap instruction exceeds desired slippage limit")
            }
            SwapError::InvalidCloseAuthority => msg!("Error: Token account has a close authority"),
            SwapError::InvalidFreezeAuthority => {
                msg!("Error: Pool token mint has a freeze authority")
            }
            SwapError::IncorrectFeeAccount => msg!("Error: Pool fee token account incorrect"),
            SwapError::ZeroTradingTokens => {
                msg!("Error: Given pool token amount results in zero trading tokens")
            }
            SwapError::FeeCalculationFailure => msg!(
                "Error: The fee calculation failed due to overflow, underflow, or unexpected 0"
            ),
            SwapError::ConversionFailure => msg!("Error: Conversion to or from u64 failed."),
            SwapError::InvalidFee => {
                msg!("Error: The provided fee does not match the program owner's constraints")
            }
            SwapError::IncorrectTokenProgramId => {
                msg!("Error: The provided token program does not match the token program expected by the swap")
            }
            SwapError::UnsupportedCurveType => {
                msg!("Error: The provided curve type is not supported by the program owner")
            }
            SwapError::InvalidCurve => {
                msg!("Error: The provided curve parameters are invalid")
            }
            SwapError::UnsupportedCurveOperation => {
                msg!("Error: The operation cannot be performed on the given curve")
            }
            SwapError::InvalidFeeAccount => {
                msg!("Error: The pool fee account is invalid")
            }
            SwapError::InstructionRetired => {
                msg!("Error: Instruction has been retired; tag 0 (Initialize) was removed — use CreatePool")
            }
            SwapError::FeeBpsMismatch => {
                msg!("Error: fee_bps does not match the fee parameters")
            }
            SwapError::ExceededLpReserve => {
                msg!("Error: Requested exact-out amount exceeds the LP-owned reserve")
            }
            SwapError::ConfigAlreadyInitialized => {
                msg!("Error: Protocol config is already initialized")
            }
            SwapError::InvalidProgramData => msg!("Error: Invalid program data account"),
            SwapError::ImmutableProgram => {
                msg!("Error: Program is immutable — no upgrade authority to verify")
            }
            SwapError::InvalidConfigAuthority => {
                msg!("Error: Signer is not the program's upgrade authority")
            }
            SwapError::ConfigNotInitialized => msg!("Error: Protocol config is not initialized"),
            SwapError::PoolCreationNotConfigured => {
                msg!("Error: Pool creation is not configured yet")
            }
            SwapError::PoolCreationRestricted => {
                msg!("Error: Pool creation is currently restricted to the admin")
            }
            SwapError::NotAdmin => msg!("Error: Signer is not the protocol admin"),
            SwapError::NotPendingAdmin => msg!("Error: Signer is not the pending admin"),
            SwapError::InvalidTreasuryDestination => {
                msg!("Error: Destination account is not a valid treasury destination")
            }
            SwapError::InvalidConfigValue => {
                msg!("Error: Config value cannot be the default pubkey")
            }
            SwapError::InvalidPoolCreationMode => {
                msg!("Error: Pool creation mode must be 0 or 1")
            }
            SwapError::VaultMintMismatch => {
                msg!("Error: Vault mint does not match the pool's seed mint")
            }
            SwapError::SourceMintMismatch => {
                msg!("Error: Source account mint does not match the pool's seed mint")
            }
            SwapError::VaultNotCanonical => {
                msg!("Error: Vault is not the pool authority's canonical associated token account")
            }
            SwapError::UnsupportedMintExtension => {
                msg!("Error: Traded mint carries an unsupported Token-2022 extension")
            }
            SwapError::FeeTierMismatch => {
                msg!("Error: Fee tier is not curated or fees are not the tier's exact split")
            }
            SwapError::BelowMinimumLpSupply => {
                msg!("Error: Withdrawal would leave the LP supply below the permanent minimum")
            }
            SwapError::UnsortedMints => {
                msg!("Error: Pool mints must be in sorted order: mint A bytes below mint B bytes")
            }
            SwapError::CreateFeeAboveMax => {
                msg!("Error: The pool creation fee is above the maximum the creator allowed")
            }
        }
    }
}

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
