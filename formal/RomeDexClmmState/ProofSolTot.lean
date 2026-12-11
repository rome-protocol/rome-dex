-- The proofs about the state machine, part twenty-six: the balances of the users and the vault of a token together never pass one `u64` (the supply of a mint). A transfer into or out of a vault keeps the sum
-- or lowers it (a payout to a user number that holds no account is lost), so every reachable state keeps what `World.Fits` says of the first one; in particular each vault holds at most a `u64`.
import RomeDexClmmState.ProofSolFinal

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The sum of one component of the users' balances (`f` selects the token). -/
def sumF (l : List (Nat × Nat)) (f : Nat × Nat → Nat) : Nat := l.foldl (fun a b => a + f b) 0

theorem sumF_acc (l : List (Nat × Nat)) (f : Nat × Nat → Nat) (a : Nat) : l.foldl (fun a b => a + f b) a = a + sumF l f := by
  induction l generalizing a with
  | nil => simp [sumF]
  | cons b rest ih =>
    unfold sumF at *
    simp only [List.foldl_cons, Nat.zero_add]
    rw [ih (a + f b), ih (f b)]
    omega

theorem sumF_cons (b : Nat × Nat) (rest : List (Nat × Nat)) (f : Nat × Nat → Nat) : sumF (b :: rest) f = f b + sumF rest f := by
  unfold sumF
  simp only [List.foldl_cons, Nat.zero_add]
  rw [sumF_acc rest f (f b)]
  rfl

theorem sumF_set (f : Nat × Nat → Nat) (hf0 : f (0, 0) = 0) (v : Nat × Nat) :
    ∀ (l : List (Nat × Nat)) (u : Nat), sumF (l.set u v) f + f (l.getD u (0, 0)) = sumF l f + (if u < l.length then f v else 0) := by
  intro l
  induction l with
  | nil =>
    intro u
    simp [sumF, hf0]
  | cons b rest ih =>
    intro u
    cases u with
    | zero =>
      simp only [List.set_cons_zero, List.getD_cons_zero, sumF_cons, List.length_cons]
      have : (0 : Nat) < rest.length + 1 := Nat.succ_pos _
      rw [if_pos this]
      omega
    | succ u =>
      simp only [List.set_cons_succ, List.getD_cons_succ, sumF_cons, List.length_cons]
      have h := ih u
      by_cases hu : u < rest.length
      · have : u + 1 < rest.length + 1 := Nat.succ_lt_succ hu
        rw [if_pos this]
        rw [if_pos hu] at h
        omega
      · have : ¬ (u + 1 < rest.length + 1) := fun hh => hu (Nat.lt_of_succ_lt_succ hh)
        rw [if_neg this]
        rw [if_neg hu] at h
        omega

/-- The balances of the users and the vault of token `x`. -/
def Tot (s : State) (x : Tok) : Nat := sumF s.bal (fun b => balTok b x) + s.vault x

theorem balTok_zero (x : Tok) : balTok (0, 0) x = 0 := by cases x <;> rfl

theorem balTok_with (b : Nat × Nat) (x y : Tok) (v : Nat) : balTok (balWith b x v) y = if y = x then v else balTok b y := by
  cases x <;> cases y <;> simp [balTok, balWith]

theorem balTok_with_self (b : Nat × Nat) (x : Tok) (v : Nat) : balTok (balWith b x v) x = v := by
  cases x <;> rfl

theorem balTok_with_ne (b : Nat × Nat) {x y : Tok} (v : Nat) (h : y ≠ x) : balTok (balWith b x v) y = balTok b y := by
  cases x <;> cases y <;> first | rfl | exact absurd rfl h

theorem toVault_tot {s s' : State} {u : Nat} {x : Tok} {amt : Nat} (h : toVault s u x amt = Except.ok s') : ∀ y, Tot s' y ≤ Tot s y := by
  intro y
  unfold toVault at h
  try dsimp only at h
  by_cases c1 : balTok (balOf s.bal u) x < amt
  · rw [if_pos c1] at h; exact (throw_ne_ok h).elim
  rw [if_neg c1] at h
  by_cases c2 : s.vault x + amt > U64_MAX
  · rw [if_pos c2] at h; exact (throw_ne_ok h).elim
  rw [if_neg c2] at h
  have e := pure_ok h
  subst e
  have hs := sumF_set (fun b => balTok b y) (balTok_zero y) (balWith (balOf s.bal u) x (balTok (balOf s.bal u) x - amt)) s.bal u
  have hv := vault_with s x y (s.vault x + amt)
  have hg : balOf s.bal u = s.bal.getD u (0, 0) := rfl
  unfold Tot
  show sumF (s.bal.set u (balWith (balOf s.bal u) x (balTok (balOf s.bal u) x - amt))) (fun b => balTok b y) +
      (s.withVault x (s.vault x + amt)).vault y ≤ sumF s.bal (fun b => balTok b y) + s.vault y
  rw [hv]
  rw [← hg] at hs
  by_cases hy : y = x
  · subst hy
    simp only [balTok_with_self, if_true] at hs ⊢
    by_cases hu : u < s.bal.length
    · rw [if_pos hu] at hs
      omega
    · rw [if_neg hu] at hs
      omega
  · rw [if_neg hy]
    simp only [balTok_with_ne _ _ hy] at hs
    by_cases hu : u < s.bal.length
    · rw [if_pos hu] at hs
      omega
    · rw [if_neg hu] at hs
      omega

theorem fromVault_tot {s s' : State} {u : Nat} {x : Tok} {amt : Nat} (h : fromVault s u x amt = Except.ok s') : ∀ y, Tot s' y ≤ Tot s y := by
  intro y
  unfold fromVault at h
  try dsimp only at h
  by_cases c1 : s.vault x < amt
  · rw [if_pos c1] at h; exact (throw_ne_ok h).elim
  rw [if_neg c1] at h
  by_cases c2 : balTok (balOf s.bal u) x + amt > U64_MAX
  · rw [if_pos c2] at h; exact (throw_ne_ok h).elim
  rw [if_neg c2] at h
  have e := pure_ok h
  subst e
  have hs := sumF_set (fun b => balTok b y) (balTok_zero y) (balWith (balOf s.bal u) x (balTok (balOf s.bal u) x + amt)) s.bal u
  have hv := vault_with s x y (s.vault x - amt)
  have hg : balOf s.bal u = s.bal.getD u (0, 0) := rfl
  unfold Tot
  show sumF (s.bal.set u (balWith (balOf s.bal u) x (balTok (balOf s.bal u) x + amt))) (fun b => balTok b y) +
      (s.withVault x (s.vault x - amt)).vault y ≤ sumF s.bal (fun b => balTok b y) + s.vault y
  rw [hv]
  rw [← hg] at hs
  by_cases hy : y = x
  · subst hy
    simp only [balTok_with_self, if_true] at hs ⊢
    by_cases hu : u < s.bal.length
    · rw [if_pos hu] at hs
      omega
    · rw [if_neg hu] at hs
      omega
  · rw [if_neg hy]
    simp only [balTok_with_ne _ _ hy] at hs
    by_cases hu : u < s.bal.length
    · rw [if_pos hu] at hs
      omega
    · rw [if_neg hu] at hs
      omega

end RomeDexClmmState.Proof
