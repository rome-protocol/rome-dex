//! Instruction builders used only by the tests.

use super::*;

/// Creates a `swap_exact_out` instruction; same accounts as `swap`.
pub fn swap_exact_out(
    program_id: &Pubkey,
    source_token_program_id: &Pubkey,
    destination_token_program_id: &Pubkey,
    pool_token_program_id: &Pubkey,
    swap_pubkey: &Pubkey,
    authority_pubkey: &Pubkey,
    user_transfer_authority_pubkey: &Pubkey,
    source_pubkey: &Pubkey,
    swap_source_pubkey: &Pubkey,
    swap_destination_pubkey: &Pubkey,
    destination_pubkey: &Pubkey,
    pool_mint_pubkey: &Pubkey,
    source_mint_pubkey: &Pubkey,
    destination_mint_pubkey: &Pubkey,
    instruction: SwapExactOut,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::SwapExactOut(instruction).pack();

    let accounts = vec![
        AccountMeta::new(*swap_pubkey, false),
        AccountMeta::new_readonly(*authority_pubkey, false),
        AccountMeta::new_readonly(*user_transfer_authority_pubkey, true),
        AccountMeta::new(*source_pubkey, false),
        AccountMeta::new(*swap_source_pubkey, false),
        AccountMeta::new(*swap_destination_pubkey, false),
        AccountMeta::new(*destination_pubkey, false),
        AccountMeta::new(*pool_mint_pubkey, false),
        AccountMeta::new_readonly(*source_mint_pubkey, false),
        AccountMeta::new_readonly(*destination_mint_pubkey, false),
        AccountMeta::new_readonly(*source_token_program_id, false),
        AccountMeta::new_readonly(*destination_token_program_id, false),
        AccountMeta::new_readonly(*pool_token_program_id, false),
    ];

    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates an `initialize_config` instruction (tag 8).
pub fn initialize_config(
    program_id: &Pubkey,
    payer_pubkey: &Pubkey,
    upgrade_authority_pubkey: &Pubkey,
    config_pubkey: &Pubkey,
    programdata_pubkey: &Pubkey,
    instruction: InitializeConfig,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::InitializeConfig(instruction).pack();
    let accounts = vec![
        AccountMeta::new(*payer_pubkey, true),
        AccountMeta::new_readonly(*upgrade_authority_pubkey, true),
        AccountMeta::new(*config_pubkey, false),
        AccountMeta::new_readonly(*programdata_pubkey, false),
        AccountMeta::new_readonly(solana_program::system_program::id(), false),
    ];
    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `set_treasury` instruction (tag 9).
pub fn set_treasury(
    program_id: &Pubkey,
    config_pubkey: &Pubkey,
    admin_pubkey: &Pubkey,
    instruction: SetTreasury,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::SetTreasury(instruction).pack();
    let accounts = vec![
        AccountMeta::new(*config_pubkey, false),
        AccountMeta::new_readonly(*admin_pubkey, true),
    ];
    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `transfer_admin` instruction (tag 10).
pub fn transfer_admin(
    program_id: &Pubkey,
    config_pubkey: &Pubkey,
    admin_pubkey: &Pubkey,
    instruction: TransferAdmin,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::TransferAdmin(instruction).pack();
    let accounts = vec![
        AccountMeta::new(*config_pubkey, false),
        AccountMeta::new_readonly(*admin_pubkey, true),
    ];
    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates an `accept_admin` instruction (tag 11).
pub fn accept_admin(
    program_id: &Pubkey,
    config_pubkey: &Pubkey,
    pending_admin_pubkey: &Pubkey,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::AcceptAdmin.pack();
    let accounts = vec![
        AccountMeta::new(*config_pubkey, false),
        AccountMeta::new_readonly(*pending_admin_pubkey, true),
    ];
    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `collect_protocol_fees` instruction (tag 12); no signers (permissionless), a token
/// program per side.
#[allow(clippy::too_many_arguments)]
pub fn collect_protocol_fees(
    program_id: &Pubkey,
    pool_pubkey: &Pubkey,
    pool_authority_pubkey: &Pubkey,
    vault_a_pubkey: &Pubkey,
    vault_b_pubkey: &Pubkey,
    dest_a_pubkey: &Pubkey,
    dest_b_pubkey: &Pubkey,
    mint_a_pubkey: &Pubkey,
    mint_b_pubkey: &Pubkey,
    config_pubkey: &Pubkey,
    token_program_a_pubkey: &Pubkey,
    token_program_b_pubkey: &Pubkey,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::CollectProtocolFees.pack();
    let accounts = vec![
        AccountMeta::new(*pool_pubkey, false),
        AccountMeta::new_readonly(*pool_authority_pubkey, false),
        AccountMeta::new(*vault_a_pubkey, false),
        AccountMeta::new(*vault_b_pubkey, false),
        AccountMeta::new(*dest_a_pubkey, false),
        AccountMeta::new(*dest_b_pubkey, false),
        AccountMeta::new_readonly(*mint_a_pubkey, false),
        AccountMeta::new_readonly(*mint_b_pubkey, false),
        AccountMeta::new_readonly(*config_pubkey, false),
        AccountMeta::new_readonly(*token_program_a_pubkey, false),
        AccountMeta::new_readonly(*token_program_b_pubkey, false),
    ];
    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `set_pool_creation` instruction (tag 13).
pub fn set_pool_creation(
    program_id: &Pubkey,
    config_pubkey: &Pubkey,
    admin_pubkey: &Pubkey,
    instruction: SetPoolCreation,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::SetPoolCreation(instruction).pack();
    let accounts = vec![
        AccountMeta::new(*config_pubkey, false),
        AccountMeta::new_readonly(*admin_pubkey, true),
    ];
    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `set_create_fee` instruction (tag 14).
pub fn set_create_fee(
    program_id: &Pubkey,
    config_pubkey: &Pubkey,
    admin_pubkey: &Pubkey,
    instruction: SetCreateFee,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::SetCreateFee(instruction).pack();
    let accounts = vec![
        AccountMeta::new(*config_pubkey, false),
        AccountMeta::new(*admin_pubkey, true),
        AccountMeta::new_readonly(solana_program::system_program::id(), false),
    ];
    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `collect_create_fees` instruction (tag 15).
pub fn collect_create_fees(
    program_id: &Pubkey,
    config_pubkey: &Pubkey,
    treasury_pubkey: &Pubkey,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::CollectCreateFees.pack();
    let accounts = vec![
        AccountMeta::new(*config_pubkey, false),
        AccountMeta::new(*treasury_pubkey, false),
    ];
    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `deposit_all_token_types` instruction.
pub fn deposit_all_token_types(
    program_id: &Pubkey,
    token_a_program_id: &Pubkey,
    token_b_program_id: &Pubkey,
    pool_token_program_id: &Pubkey,
    swap_pubkey: &Pubkey,
    authority_pubkey: &Pubkey,
    user_transfer_authority_pubkey: &Pubkey,
    deposit_token_a_pubkey: &Pubkey,
    deposit_token_b_pubkey: &Pubkey,
    swap_token_a_pubkey: &Pubkey,
    swap_token_b_pubkey: &Pubkey,
    pool_mint_pubkey: &Pubkey,
    destination_pubkey: &Pubkey,
    token_a_mint_pubkey: &Pubkey,
    token_b_mint_pubkey: &Pubkey,
    instruction: DepositAllTokenTypes,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::DepositAllTokenTypes(instruction).pack();

    let accounts = vec![
        AccountMeta::new_readonly(*swap_pubkey, false),
        AccountMeta::new_readonly(*authority_pubkey, false),
        AccountMeta::new_readonly(*user_transfer_authority_pubkey, true),
        AccountMeta::new(*deposit_token_a_pubkey, false),
        AccountMeta::new(*deposit_token_b_pubkey, false),
        AccountMeta::new(*swap_token_a_pubkey, false),
        AccountMeta::new(*swap_token_b_pubkey, false),
        AccountMeta::new(*pool_mint_pubkey, false),
        AccountMeta::new(*destination_pubkey, false),
        AccountMeta::new_readonly(*token_a_mint_pubkey, false),
        AccountMeta::new_readonly(*token_b_mint_pubkey, false),
        AccountMeta::new_readonly(*token_a_program_id, false),
        AccountMeta::new_readonly(*token_b_program_id, false),
        AccountMeta::new_readonly(*pool_token_program_id, false),
    ];

    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `withdraw_all_token_types` instruction.
pub fn withdraw_all_token_types(
    program_id: &Pubkey,
    pool_token_program_id: &Pubkey,
    token_a_program_id: &Pubkey,
    token_b_program_id: &Pubkey,
    swap_pubkey: &Pubkey,
    authority_pubkey: &Pubkey,
    user_transfer_authority_pubkey: &Pubkey,
    pool_mint_pubkey: &Pubkey,
    source_pubkey: &Pubkey,
    swap_token_a_pubkey: &Pubkey,
    swap_token_b_pubkey: &Pubkey,
    destination_token_a_pubkey: &Pubkey,
    destination_token_b_pubkey: &Pubkey,
    token_a_mint_pubkey: &Pubkey,
    token_b_mint_pubkey: &Pubkey,
    instruction: WithdrawAllTokenTypes,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::WithdrawAllTokenTypes(instruction).pack();

    let accounts = vec![
        AccountMeta::new_readonly(*swap_pubkey, false),
        AccountMeta::new_readonly(*authority_pubkey, false),
        AccountMeta::new_readonly(*user_transfer_authority_pubkey, true),
        AccountMeta::new(*pool_mint_pubkey, false),
        AccountMeta::new(*source_pubkey, false),
        AccountMeta::new(*swap_token_a_pubkey, false),
        AccountMeta::new(*swap_token_b_pubkey, false),
        AccountMeta::new(*destination_token_a_pubkey, false),
        AccountMeta::new(*destination_token_b_pubkey, false),
        AccountMeta::new_readonly(*token_a_mint_pubkey, false),
        AccountMeta::new_readonly(*token_b_mint_pubkey, false),
        AccountMeta::new_readonly(*pool_token_program_id, false),
        AccountMeta::new_readonly(*token_a_program_id, false),
        AccountMeta::new_readonly(*token_b_program_id, false),
    ];

    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `deposit_single_token_type_exact_amount_in` instruction.
pub fn deposit_single_token_type_exact_amount_in(
    program_id: &Pubkey,
    source_token_program_id: &Pubkey,
    pool_token_program_id: &Pubkey,
    swap_pubkey: &Pubkey,
    authority_pubkey: &Pubkey,
    user_transfer_authority_pubkey: &Pubkey,
    source_token_pubkey: &Pubkey,
    swap_token_a_pubkey: &Pubkey,
    swap_token_b_pubkey: &Pubkey,
    pool_mint_pubkey: &Pubkey,
    destination_pubkey: &Pubkey,
    source_mint_pubkey: &Pubkey,
    instruction: DepositSingleTokenTypeExactAmountIn,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::DepositSingleTokenTypeExactAmountIn(instruction).pack();

    let accounts = vec![
        AccountMeta::new(*swap_pubkey, false),
        AccountMeta::new_readonly(*authority_pubkey, false),
        AccountMeta::new_readonly(*user_transfer_authority_pubkey, true),
        AccountMeta::new(*source_token_pubkey, false),
        AccountMeta::new(*swap_token_a_pubkey, false),
        AccountMeta::new(*swap_token_b_pubkey, false),
        AccountMeta::new(*pool_mint_pubkey, false),
        AccountMeta::new(*destination_pubkey, false),
        AccountMeta::new_readonly(*source_mint_pubkey, false),
        AccountMeta::new_readonly(*source_token_program_id, false),
        AccountMeta::new_readonly(*pool_token_program_id, false),
    ];

    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

/// Creates a `withdraw_single_token_type_exact_amount_out` instruction.
pub fn withdraw_single_token_type_exact_amount_out(
    program_id: &Pubkey,
    pool_token_program_id: &Pubkey,
    destination_token_program_id: &Pubkey,
    swap_pubkey: &Pubkey,
    authority_pubkey: &Pubkey,
    user_transfer_authority_pubkey: &Pubkey,
    pool_mint_pubkey: &Pubkey,
    pool_token_source_pubkey: &Pubkey,
    swap_token_a_pubkey: &Pubkey,
    swap_token_b_pubkey: &Pubkey,
    destination_pubkey: &Pubkey,
    destination_mint_pubkey: &Pubkey,
    instruction: WithdrawSingleTokenTypeExactAmountOut,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::WithdrawSingleTokenTypeExactAmountOut(instruction).pack();

    let accounts = vec![
        AccountMeta::new(*swap_pubkey, false),
        AccountMeta::new_readonly(*authority_pubkey, false),
        AccountMeta::new_readonly(*user_transfer_authority_pubkey, true),
        AccountMeta::new(*pool_mint_pubkey, false),
        AccountMeta::new(*pool_token_source_pubkey, false),
        AccountMeta::new(*swap_token_a_pubkey, false),
        AccountMeta::new(*swap_token_b_pubkey, false),
        AccountMeta::new(*destination_pubkey, false),
        AccountMeta::new_readonly(*destination_mint_pubkey, false),
        AccountMeta::new_readonly(*pool_token_program_id, false),
        AccountMeta::new_readonly(*destination_token_program_id, false),
    ];

    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}
