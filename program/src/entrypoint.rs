//! Program entrypoint definitions

use {
    crate::{error::SwapError, processor::Processor},
    solana_program::{
        account_info::AccountInfo, entrypoint::ProgramResult, program_error::PrintProgramError,
        pubkey::Pubkey,
    },
};

solana_program::entrypoint!(process_instruction);
fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    if let Err(error) = Processor::process(program_id, accounts, instruction_data) {
        error.print::<SwapError>();
        return Err(error);
    }
    Ok(())
}

// ---
// From spl-token-swap (Solana Program Library), Copyright Solana Labs, licensed
// under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt). Not
// modified by Rome Protocol apart from this notice. See NOTICE.
