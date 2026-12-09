//! Program errors. Variant order is the on-chain error code.

use {solana_program::program_error::ProgramError, thiserror::Error};

/// Errors returned by the CLMM program.
#[derive(Clone, Debug, Eq, Error, PartialEq)]
pub enum ClmmError {
    /// A tick was outside `[MIN_TICK, MAX_TICK]`.
    #[error("Tick out of bounds")]
    TickOutOfBounds,
    /// A sqrt-price was outside `[MIN_SQRT_PRICE, MAX_SQRT_PRICE]`.
    #[error("Sqrt price out of bounds")]
    SqrtPriceOutOfBounds,
    /// Arithmetic overflowed or underflowed.
    #[error("Math overflow")]
    MathOverflow,
    /// Liquidity or the swap amount was zero where a positive value is required.
    #[error("Zero liquidity")]
    ZeroLiquidity,
    /// Tick range is empty or not aligned to the tick spacing.
    #[error("Invalid tick range")]
    InvalidTickRange,
    /// A tick array with its bit set that the swap walk needs was not passed, or more than three or repeated arrays were passed.
    #[error("Invalid tick array sequence")]
    InvalidTickArraySequence,
    /// Instruction data failed to parse.
    #[error("Invalid instruction")]
    InvalidInstruction,
    /// The account is already initialized.
    #[error("Already initialized")]
    AlreadyInitialized,
    /// The account is not initialized.
    #[error("Uninitialized")]
    Uninitialized,
    /// A PDA or ATA does not match the supplied account.
    #[error("Address mismatch")]
    AddressMismatch,
    /// An account does not match the pool or position it must belong to.
    #[error("Invalid token account")]
    InvalidTokenAccount,
    /// The token program is not SPL Token.
    #[error("Incorrect token program")]
    IncorrectTokenProgram,
    /// The signer is not the owner named in state.
    #[error("Unauthorized")]
    Unauthorized,
    /// The realized amount violates the caller's slippage bound.
    #[error("Slippage exceeded")]
    SlippageExceeded,
    /// Instruction parameters are outside the accepted domain.
    #[error("Invalid parameters")]
    InvalidParams,
}

impl From<ClmmError> for ProgramError {
    fn from(e: ClmmError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
