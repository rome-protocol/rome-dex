//! Swap curves.

pub mod base;
pub mod calculator;
#[cfg(not(feature = "production"))]
pub mod constant_price;
pub mod constant_product;
pub mod fees;
#[cfg(not(feature = "production"))]
pub mod offset;

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
