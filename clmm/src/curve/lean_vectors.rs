//! Replay of `contracts/test/vectors/lean-clmm.json`: the rows of the Lean model of this module's math (`formal/RomeDexClmm/Spec.lean`), run against the
//! real functions. Each row is an operation, its arguments and the model's result (`none` where a checked operation or a 256-bit or 512-bit integer
//! operation fails, where the Rust returns an error). The test demands the same result on every row, so a change to `mod.rs`, `tick_math.rs`,
//! `liquidity_math.rs`, `swap_math.rs` or `fee_math.rs` that the model does not follow, or a model that drifts from them, fails here. The file is written by
//! `formal/check.sh vectors` from the model; never regenerate it from Rust.

use {
    super::{
        fee_math::{fee_growth_delta, fee_growth_inside, fees_owed},
        liquidity_math::{add_liquidity_delta, get_amount_0_delta, get_amount_1_delta},
        mul_div_ceil, mul_div_floor, mul_shift_q64,
        swap_math::{compute_swap_step, next_sqrt_price_from_amount_0_in, next_sqrt_price_from_amount_1_in},
        tick_math::{get_sqrt_price_at_tick, get_tick_at_sqrt_price},
        u512_div_ceil, u512_div_floor, U512,
    },
    std::collections::BTreeMap,
};

const PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../contracts/test/vectors/lean-clmm.json");

fn n(s: &str) -> u128 {
    s.parse().unwrap_or_else(|_| panic!("not a u128: {s}"))
}

fn big(s: &str) -> U512 {
    U512::from_dec_str(s).unwrap_or_else(|_| panic!("not a U512: {s}"))
}

fn tick(s: &str) -> i32 {
    s.parse().unwrap_or_else(|_| panic!("not an i32: {s}"))
}

/// `["none"]` or `["some", v...]`: the row's result, every value as its decimal text.
fn want(res: &[&str]) -> Option<Vec<String>> {
    match res[0] {
        "none" => {
            assert_eq!(res.len(), 1);
            None
        }
        "some" => Some(res[1..].iter().map(|s| s.to_string()).collect()),
        other => panic!("a result is none or some, not {other}"),
    }
}

/// The Rust result as the row's decimal text: `None` for every `Err`.
fn one<T: ToString>(r: Result<T, crate::error::ClmmError>) -> Option<Vec<String>> {
    r.ok().map(|v| vec![v.to_string()])
}

/// The index of the result in a row of `op`: the operation, then its arguments.
fn result_at(op: &str) -> usize {
    match op {
        "mul_shift_q64" | "u512_div_floor" | "u512_div_ceil" | "fee_growth_delta" => 3,
        "mul_div_floor" | "mul_div_ceil" | "next_sqrt_price_from_amount_0_in" | "next_sqrt_price_from_amount_1_in" | "fees_owed" => 4,
        "get_sqrt_price_at_tick" | "get_tick_at_sqrt_price" => 2,
        "get_amount_0_delta" | "get_amount_1_delta" => 5,
        "add_liquidity_delta" => 3,
        "compute_swap_step" => 6,
        "fee_growth_inside" => 7,
        other => panic!("unknown operation {other}"),
    }
}

/// The call of one row, with its arguments already parsed: only the call runs inside `catch_unwind`, so a row whose argument does not parse fails the test
/// and cannot pass as a model `none`.
type Call = Box<dyn FnOnce() -> Option<Vec<String>> + std::panic::UnwindSafe>;

/// What the real function returns on the row's arguments, as decimal text; `None` for every `Err`. The arguments are parsed here, before the call is made.
fn run(op: &str, c: &[&str]) -> Call {
    match op {
        "mul_shift_q64" => {
            let (a, b) = (n(c[1]), n(c[2]));
            Box::new(move || one(mul_shift_q64(a, b)))
        }
        "mul_div_floor" => {
            let (a, b, d) = (n(c[1]), n(c[2]), n(c[3]));
            Box::new(move || one(mul_div_floor(a, b, d)))
        }
        "mul_div_ceil" => {
            let (a, b, d) = (n(c[1]), n(c[2]), n(c[3]));
            Box::new(move || one(mul_div_ceil(a, b, d)))
        }
        "u512_div_floor" => {
            let (a, b) = (big(c[1]), big(c[2]));
            Box::new(move || one(u512_div_floor(a, b)))
        }
        "u512_div_ceil" => {
            let (a, b) = (big(c[1]), big(c[2]));
            Box::new(move || one(u512_div_ceil(a, b)))
        }
        "get_sqrt_price_at_tick" => {
            let t = tick(c[1]);
            Box::new(move || one(get_sqrt_price_at_tick(t)))
        }
        "get_tick_at_sqrt_price" => {
            let p = n(c[1]);
            Box::new(move || one(get_tick_at_sqrt_price(p)))
        }
        "get_amount_0_delta" => {
            let (a, b, l, up) = (n(c[1]), n(c[2]), n(c[3]), flag(c[4]));
            Box::new(move || one(get_amount_0_delta(a, b, l, up)))
        }
        "get_amount_1_delta" => {
            let (a, b, l, up) = (n(c[1]), n(c[2]), n(c[3]), flag(c[4]));
            Box::new(move || one(get_amount_1_delta(a, b, l, up)))
        }
        "add_liquidity_delta" => {
            let (l, d) = (n(c[1]), c[2].parse::<i128>().unwrap_or_else(|_| panic!("not an i128: {}", c[2])));
            Box::new(move || one(add_liquidity_delta(l, d)))
        }
        "next_sqrt_price_from_amount_0_in" => {
            let (p, l, a) = (n(c[1]), n(c[2]), n(c[3]));
            Box::new(move || one(next_sqrt_price_from_amount_0_in(p, l, a)))
        }
        "next_sqrt_price_from_amount_1_in" => {
            let (p, l, a) = (n(c[1]), n(c[2]), n(c[3]));
            Box::new(move || one(next_sqrt_price_from_amount_1_in(p, l, a)))
        }
        "compute_swap_step" => {
            let (cur, tgt, l, rem) = (n(c[1]), n(c[2]), n(c[3]), n(c[4]));
            let fee = u32::try_from(n(c[5])).unwrap_or_else(|_| panic!("not a u32: {}", c[5]));
            Box::new(move || {
                compute_swap_step(cur, tgt, l, rem, fee).ok().map(|s| {
                    vec![s.sqrt_price_next.to_string(), s.amount_in.to_string(), s.amount_out.to_string(), s.fee_amount.to_string()]
                })
            })
        }
        "fee_growth_delta" => {
            let (a, l) = (n(c[1]), n(c[2]));
            Box::new(move || one(fee_growth_delta(a, l)))
        }
        "fee_growth_inside" => {
            let (lo, hi, cur, g, fo_lo, fo_hi) = (tick(c[1]), tick(c[2]), tick(c[3]), n(c[4]), n(c[5]), n(c[6]));
            Box::new(move || Some(vec![fee_growth_inside(lo, hi, cur, g, fo_lo, fo_hi).to_string()]))
        }
        "fees_owed" => {
            let (a, b, d) = (n(c[1]), n(c[2]), n(c[3]));
            Box::new(move || one(fees_owed(a, b, d)))
        }
        other => panic!("unknown operation {other}"),
    }
}

/// The flag of a row: `0` or `1`, nothing else.
fn flag(s: &str) -> bool {
    match s {
        "0" => false,
        "1" => true,
        other => panic!("a flag is 0 or 1, not {other}"),
    }
}

#[test]
fn rust_returns_what_the_lean_model_returns() {
    let text = std::fs::read_to_string(PATH).expect("contracts/test/vectors/lean-clmm.json is missing");
    let mut counts = BTreeMap::<String, (usize, usize)>::new();
    for line in text.lines().filter(|l| l.starts_with("[\"")) {
        // A row is a JSON array of strings with no escapes: the odd pieces between the quotes.
        let cells: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
        let op = cells[0];
        let expected = want(&cells[result_at(op)..]);
        // The arguments are parsed outside `catch_unwind`; a call that panics (an overflow of the 256-bit or 512-bit integers) is the model's `none`.
        let call = run(op, &cells);
        let got = std::panic::catch_unwind(call).unwrap_or(None);
        assert_eq!(got, expected, "the Rust and the Lean model differ on {line}");
        let e = counts.entry(op.to_string()).or_default();
        if got.is_some() {
            e.0 += 1;
        } else {
            e.1 += 1;
        }
    }
    // Every operation is replayed, and each has rows that succeed (and, where an operation can fail, rows that fail closed).
    assert_eq!(counts.len(), 16, "an operation is missing from the file: {counts:?}");
    for (op, (some, none)) in &counts {
        assert!(*some > 30, "{op}: too few rows that return a value ({some} some, {none} none)");
        if op != "fee_growth_inside" {
            assert!(*none > 5, "{op}: too few rows that fail closed ({some} some, {none} none)");
        }
    }
}
