# v8 Consensus, Flat Transaction Schema, and the KEL Walk

Version 8 transactions use a **flat serialized schema**: the JSON/doc root carries
the signer `public_key` and the four KEL hash fields directly
(`prev_public_key_hash`, `public_key_hash`, `prerotated_key_hash`,
`twice_prerotated_key_hash`). There is no `rotations[]` array in v8 JSON, no
`pq_public_key` field, and no `|pq:<key>|` hash suffix. An optional confirming
half uses `confirming_*` fields (serialized as empty strings for single-step
events). PQ keys are carried in `public_key` (or branch relationship
`public_key`) and ML-DSA-65 verification is selected when the key is 1,952
bytes. Internal rotation elements exist only as an in-memory construct and are
never exposed in v8 serialization.

## 1. Version Rules

```mermaid
flowchart TD
    A["Transaction received"] --> B{"version"}
    B -->|"< 7 or > 8"| X["Reject"]
    B -->|"7"| C["Secp256k1 transaction<br/>legacy secp KEL pairs still valid"]
    B -->|"8"| D["ML-DSA-65 flat transaction"]
    D --> H["Verify PQ signature against<br/>address derived from ML-DSA pubkey"]
    C --> I["Verify secp signature"]
    H --> J{"KEL / fork / value checks pass?"}
    I --> J
    J -->|"yes"| K["Accept"]
    J -->|"no"| X
```

A v8 transaction has one transaction-level ML-DSA-65 signature. Inputs do not
carry per-input witnesses; the signer address is derived from the 1,952-byte
ML-DSA-65 public key and authorized against the KEL/output rules.

## 2. Flat v8 Transaction Data Model

Version 7 keeps its original top-level KEL scalars. Version 8 is **flat** in
its wire/JSON schema: the transaction root *is* the signing envelope and carries
the four KEL hash fields itself.

| Level | Fields | Meaning |
| --- | --- | --- |
| v7 top-level `Transaction` | `public_key_hash`, `prerotated_key_hash`, `twice_prerotated_key_hash`, `prev_public_key_hash` | Legacy v7 KEL position and precommitments (unchanged) |
| v8 top-level `Transaction` | `public_key`, `transaction_signature` (`id` in JSON), `hash`, `version`, `time`, `inputs`, `outputs`, `fee`, `masternode_fee`, `relationship`, `relationship_hash`, `inception_public_key_hash`, `counter`, plus the four KEL hash fields | Signing envelope; KEL hashes live on the root |
| v8 confirming half | `confirming_prev_public_key_hash`, `confirming_public_key_hash`, `confirming_prerotated_key_hash`, `confirming_twice_prerotated_key_hash`, `confirming_public_key`, `confirming_signature` | Optional confirming step; empty strings when absent |

Internal rotation elements (`KELRotationElement`) exist only in memory during
construction/validation and are **not serialized** into v8 JSON. `MAX_ROTATIONS_PER_TXN`
is an internal cap (2) and does not appear in any serialized document.

Canonical v8 JSON (single-step, no confirming half):

```json
{
  "version": 8,
  "public_key": "<ML-DSA pub 1952 B hex>",
  "id": "<ML-DSA tx signature base64>",
  "inputs": [],
  "outputs": [],
  "fee": 0,
  "masternode_fee": 0,
  "inception_public_key_hash": "<root>",
  "counter": 1,
  "prev_public_key_hash": "",
  "public_key_hash": "<yada1 address>",
  "prerotated_key_hash": "<Kn+2 address>",
  "twice_prerotated_key_hash": "<Kn+3 address>",
  "confirming_prev_public_key_hash": "",
  "confirming_public_key_hash": "",
  "confirming_prerotated_key_hash": "",
  "confirming_twice_prerotated_key_hash": "",
  "confirming_public_key": "",
  "confirming_signature": ""
}
```

Canonical v8 JSON (two-step fused KEL advance):

```json
{
  "version": 8,
  "public_key": "<p0 ML-DSA pub>",
  "id": "<ML-DSA tx signature by p0>",
  ...
  "prev_public_key_hash": "<tip>",
  "public_key_hash": "<p1 address>",
  "prerotated_key_hash": "<p2 address>",
  "twice_prerotated_key_hash": "<p3 address>",
  "confirming_prev_public_key_hash": "<p1 address>",
  "confirming_public_key_hash": "<p2 address>",
  "confirming_prerotated_key_hash": "<p3 address>",
  "confirming_twice_prerotated_key_hash": "<p4 address>",
  "confirming_public_key": "<p2 pub hex>",
  "confirming_signature": "<ML-DSA signature over txn hash by p1>"
}
```

`Transaction.from_dict()` still accepts the transitional legacy root-field form
on input and derives the internal scalar mirrors from the root fields. If both
root and rotation copies are present and disagree, deserialization rejects the
transaction. `Transaction.to_dict()` always emits canonical flat v8.

## 3. Signed Fields and Hashing

```mermaid
sequenceDiagram
    participant Signer as p0
    participant Txn as v8 Transaction
    participant Verifier as Node

    Signer->>Txn: construct fields (time, inputs, outputs, public key, KEL commitments)
    Txn->>Txn: build flat preimage<br/>publicKey + time + dh + rid + relationships +<br/>fees + inputs + outputs + version + KEL fields
    Txn->>Txn: SHA-256 -> hash
    Signer->>Txn: ML-DSA-65 sign(hash) -> id
    Signer->>Txn: p1 ML-DSA-65 sign(hash) -> confirming_signature
    Verifier->>Txn: recompute hash and verify both signatures
```

The v8 hash preimage covers the flat root fields only. `confirming_public_key`
and `confirming_signature` sign the same transaction hash; the top-level
transaction signature covers the root. No rotation-array fragment is appended,
and there is no `|pq:<key>|` suffix.

## 4. KEL Event Projection

Chain logic operates on **events**, not on serialized transaction arrays. One
v8 transaction projects to its KEL tip via its root KEL hash fields (and, when
present, its confirming half). Child transactions link to the confirming
`public_key_hash`, not to the top-level `p0`.

### Parent resolution flow

```mermaid
sequenceDiagram
    participant Child as Child txn (prev=p1)
    participant Lookup as get_onchain_parent()
    participant Block as On-chain flat v8 txn
    participant KEL as KeyEventLog

    Child->>Lookup: txn.prev_public_key_hash = p1
    Lookup->>Block: query matching flat v8 txn (pkh/pre/twice)
    Block-->>Lookup: flat v8 transaction p0…p2 (+ confirming p1→p2)
    Lookup->>KEL: parent event = confirming half p1
    KEL-->>Child: verified parent + slot rules
```

Parent resolution reads the flat v8 document's root KEL fields plus the
optional confirming half to derive the authoritative parent tip.

## 5. Block Selection and Reorg

```mermaid
flowchart TD
    A["Mempool flat v8 transactions"] --> B["Filter malformed / duplicate KEL slots"]
    B --> C["Build candidate KEL chains from flat root fields"]
    C --> D["Select chains fitting block size / caps"]
    D --> E["Compute coinbase rewards + flat v8 coinbase"]
    E --> F["Sign block (ML-DSA-65)"]
    F --> G["Broadcast / P2P"]
    G --> H{"Peer verify"}
    H -->|"new tip"| I["Insert block"]
    H -->|"fork / higher work"| J["Reorg rollback"]
    I --> K["TokenState.apply_block + KEL tag update"]
    J --> L["TokenState.reverse_from(index)"]
    L --> K
```

Reorg rollback is deterministic: token events are ordered by
`(block_index, seq)` and reversed newest-first before re-applying the canonical
branch.

## 6. Fork Activation Guardrails

- `KEL_MULTI_ROTATION_FORK` gates v8 flat-schema acceptance.
- `ML_KEM_FORK` gates KEM requirement in P2P.
- Startup checks fail fast if ML-DSA or ML-KEM is unavailable for a configured
  v8 fork.
- `miningpool.py` and `/mine-block` return controlled errors if the node has no
  PQ signing key instead of unpacking `None`.
- v8 coinbase is a fused two-rotation flat v8 transaction with non-empty
  precommitment fields (`public_key_hash`, `prerotated_key_hash`,
  `twice_prerotated_key_hash`, and `confirming_*`) on the miner PQ chain.
