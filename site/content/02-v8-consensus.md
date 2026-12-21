# v8 Consensus, Fused Rotations, and the KEL Walk


> **Current v8 schema update (2026-12-20):** v8 transactions are flat rather
> than rotation-array-based. The root carries the primary signer `public_key`
> and KEL hashes (`prev_public_key_hash`, `public_key_hash`,
> `prerotated_key_hash`, `twice_prerotated_key_hash`). The optional confirming
> half uses `confirming_*` fields (including `confirming_public_key` and
> `confirming_signature`), which are serialized as empty strings for
> single-step events. `pq_public_key` and the `|pq:<key>|` hash suffix were
> removed; PQ keys are carried in `public_key` (or branch relationship
> `public_key`) and ML-DSA verification is selected when the key is 1952 bytes.
> Sections below describe the earlier rotation-array design.

## 1. Version Rules

```mermaid
flowchart TD
    A["Transaction received"] --> B{"version"}
    B -->|"< 7 or > 8"| X["Reject"]
    B -->|"7"| C["Secp256k1 transaction<br/>legacy U/C KEL pairs still valid"]
    B -->|"8"| D["ML-DSA-65 transaction"]
    D --> E{"rotations present?"}
    E -->|"yes"| F["Expand to unconfirmed + confirming events<br/>validate rotation structure/signatures"]
    E -->|"no"| G["Single v8 transaction event<br/>must satisfy KEL / coinbase rules"]
    F --> H["Verify PQ signature against<br/>address derived from ML-DSA pubkey"]
    G --> H
    C --> I["Verify secp signature"]
    H --> J{"KEL / fork / value checks pass?"}
    I --> J
    J -->|"yes"| K["Accept"]
    J -->|"no"| X
```

A v8 transaction has one transaction-level signature. Inputs do **not** carry
per-input witnesses; the signer address is derived from the 1,952-byte
ML-DSA-65 public key and authorized against the KEL/output rules.

## 2. Transaction & Rotation Data Model

Version 7 keeps its original top-level KEL scalars. Version 8 is
**rotation-only** in its wire/JSON schema: the transaction root is the signing
envelope, and the four KEL hash fields live only inside `rotations[]` elements.

| Level | Fields | Meaning |
| --- | --- | --- |
| v7 top-level `Transaction` | `public_key_hash`, `prerotated_key_hash`, `twice_prerotated_key_hash`, `prev_public_key_hash` | Legacy v7 KEL position and precommitments (unchanged) |
| v8 top-level `Transaction` | `public_key`, `pq_public_key`, `transaction_signature` (`id` in JSON), `hash`, `version`, `time`, `inputs`, `outputs`, `fee`, `masternode_fee`, `relationship`, `relationship_hash`, `inception_public_key_hash`, `counter`, `rotations` | Envelope only; no top-level KEL hash scalars |
| `rotations[i]` | `prev_public_key_hash`, `public_key_hash`, `prerotated_key_hash`, `twice_prerotated_key_hash` | KEL step and its link to the previous event/tip |
| `rotations[i > 0]` | plus `public_key` and `signature` | Each later fused step reveals its key and signs the transaction hash |

```mermaid
classDiagram
    class Transaction {
      +int time
      +str transaction_signature
      +str hash
      +int version
      +str public_key
      +str pq_public_key
      +str inception_public_key_hash
      +int counter
      +Input[] inputs
      +Output[] outputs
      +str relationship
      +str relationship_hash
      +KELRotationElement[] rotations
      +to_dict()
      +expand_multi_rotation_events()
    }
    class KELRotationElement {
      +str prev_public_key_hash
      +str public_key_hash
      +str prerotated_key_hash
      +str twice_prerotated_key_hash
      +str public_key
      +str signature
    }
    class Input {
      +str signature
      +str input_txn
    }
    class Output {
      +str to
      +float value
    }
    Transaction "1" o-- "1..2" KELRotationElement : rotations
    Transaction "1" o-- "*" Input : inputs
    Transaction "1" o-- "*" Output : outputs
```

In JSON, `transaction_signature` is serialized as `id`. Canonical v8 JSON:

```json
{
  "version": 8,
  "public_key": "<ML-DSA pub>",
  "pq_public_key": "<ML-DSA pub>",
  "id": "<ML-DSA tx signature>",
  "inputs": [],
  "outputs": [],
  "fee": 0,
  "masternode_fee": 0,
  "inception_public_key_hash": "<root>",
  "counter": 2,
  "rotations": [
    {
      "prev_public_key_hash": "<tip>",
      "public_key_hash": "<K1>",
      "prerotated_key_hash": "<K2>",
      "twice_prerotated_key_hash": "<K3>"
    },
    {
      "prev_public_key_hash": "<K1>",
      "public_key_hash": "<K2>",
      "prerotated_key_hash": "<K3>",
      "twice_prerotated_key_hash": "<K4>",
      "public_key": "<K2 pub>",
      "signature": "<K2 element signature>"
    }
  ]
}
```

`Transaction.from_dict()` still accepts the transitional legacy root-field
form on input and derives the internal scalar mirrors from `rotations[0]`
(and fills missing per-element `prev_public_key_hash` links). If both root and
rotation copies are present and disagree, deserialization rejects the
transaction. `Transaction.to_dict()` always emits canonical rotation-only v8.

`MAX_ROTATIONS_PER_TXN = 2`. A fused v8 event has two elements:

- `rotations[0]`: unconfirmed half (`prev == tip`), carries the transaction
  inputs, outputs and relationship.
- `rotations[1]`: confirming half (`prev == rotations[0].public_key_hash`),
  reveals `p1` and its ML-DSA signature; no separate outputs are needed.

A single-element `rotations` array is valid for a standalone one-step v8 KEL
event (for example hardware-wallet PQ inception or an off-chain password
branch step). Its `prev_public_key_hash` is empty for inception or the
previous tip for a confirming step. Empty `rotations` is only for non-KEL v8
transactions such as coinbase and plain PQ spends.

`expand_multi_rotation_events()` creates two legacy-shaped events:

```mermaid
flowchart LR
    T["Fused v8 txn<br/>signer p0"] --> R0["rotations[0]<br/>pkh=p0 pre=p1 twice=p2<br/>inputs, outputs, relationship"]
    T --> R1["rotations[1]<br/>pkh=p1 pre=p2 twice=p3<br/>evidence signature by p1"]
    R0 --> E0["Event 0: UNCONFIRMED<br/>id = txn.id"]
    R1 --> E1["Event 1: CONFIRMING<br/>id = rotations[1].signature"]
```

## 3. Signed Fields and Hashing

```mermaid
sequenceDiagram
    participant Signer as p0
    participant Txn as v8 Transaction
    participant Verifier as Node

    Signer->>Txn: construct fields (time, inputs, outputs, public key, commitments)
    Txn->>Txn: build preimage<br/>publicKey + time + dh + rid + relationships +<br/>fees + inputs + outputs + version + KEL fields +<br/>rotations + pq suffix
    Txn->>Txn: SHA-256 -> hash
    Signer->>Txn: ML-DSA-65 sign(hash) -> id
    Signer->>Txn: p1 sign(hash) -> rotations[1].signature
    Verifier->>Txn: recompute hash and verify both signatures
```

The v8 hash preimage is unchanged for existing fused vectors: internally the
four scalars are mirrored from `rotations[0]`, and `rotations_to_string` is
appended for multi-element arrays. For a single-element rotation the element
fields are already covered by the mirrored scalars, so no duplicate rotation
fragment is appended. The hash appends `|pq:<pqPublicKey>|`; `rotations[1]`
and any later element sign the same transaction hash. The first rotation is
covered by the top-level transaction signature.

## 4. KEL Event Projection

Chain logic must operate on **events**, not transactions, because one v8
transaction owns two rotation elements.

```mermaid
flowchart TD
    T["Submitted / mined transactions"] --> F["flatten transactions -> KELChainEvent[]"]
    F --> R["resolve roots"]
    R --> W["walk children<br/>using confirming-half tip"]
    W --> C["verify_kel_step(prev_event, next_event)"]
    C --> D{"chain complete?"}
    D -->|"yes"| B["include unique parent txns in block"]
    D -->|"no"| O["discard / defer; log orphan reason"]
```

A fused parent is represented on-chain by one transaction. Its authoritative
KEL tip is the expanded confirming half (`p1`). Child transactions must link to
that confirming `public_key_hash`, not to the top-level `p0`.

### Parent resolution flow

```mermaid
sequenceDiagram
    participant Child as Child txn (prev=p1)
    participant Lookup as get_onchain_parent()
    participant Block as On-chain fused txn
    participant KEL as KeyEventLog

    Child->>Lookup: txn.prev_public_key_hash = p1
    Lookup->>Block: query matching txn (pkh/pre/twice)
    Block-->>Lookup: fused transaction p0…p2
    Lookup->>Lookup: expand_multi_rotation_events()
    Lookup->>KEL: parent event = confirming half p1
    KEL-->>Child: verified parent + slot rules
```

This was the root cause of the original derived-child orphan: the raw fused
transaction’s `public_key_hash` is `p0`, while children link to `p1`.

## 5. KEL Rotation Shapes

### Legacy v7 U/C Pair

```mermaid
flowchart LR
    Tip["KEL tip K_n"] --> U["U: unconfirmed<br/>pkh=K_n+1 pre=K_n+2 twice=PQ0"]
    U --> C["C: confirming<br/>pkh=K_n+2 pre=PQ0 twice=PQ1"]
    C --> V["v8 fused successor<br/>pkh=PQ0 pre=PQ1 twice=PQ2"]
```

### Post-Fork Fused Rotation

```mermaid
flowchart LR
    P0["Current tip p0"] --> E0["Transaction rotation[0]<br/>p0 -> p1 -> p2"]
    E0 --> E1["Transaction rotation[1]<br/>p1 -> p2 -> p3"]
    E1 --> Tip2["KEL tip after txn = p1"]
```

The fused transaction is self-confirming: the confirming half is inside the
same transaction. This is why the block event classifier treats a transaction
with `rotations` as a confirming-capable KEL event. Off-chain branch steps and
hardware-wallet inception use the one-element rotation form instead and are
classified by the normal KEL rules.

## 6. Block Selection and Reorg

```mermaid
flowchart TD
    A["Mempool transactions"] --> B["Filter malformed / duplicate KEL slots"]
    B --> C["Build candidate KEL chains"]
    C --> D["Select chains fitting block size / caps"]
    D --> E["Compute coinbase rewards + v8 coinbase"]
    E --> F["Sign block"]
    F --> G["Broadcast / P2P"]
    G --> H{"Peer verify"}
    H -->|"new tip"| I["Insert block"]
    H -->|"fork / higher work"| J["Reorg rollback"]
    I --> K["TokenState.apply_block + KEL tag update"]
    J --> L["TokenState.reverse_from(index)"]
    L --> K
```

Reorg rollback is deterministic: token events are ordered by
`(block_index, seq)` and reversed newest-first before you re-apply the canonical
branch.

## 7. Fork Activation Guardrails

- `KEL_MULTI_ROTATION_FORK` gates v8 multi-rotation acceptance.
- `ML_KEM_FORK` gates KEM requirement in P2P.
- Startup checks fail fast if ML-DSA or ML-KEM is unavailable for a configured
  v8 fork.
- `miningpool.py` and `/mine-block` return controlled errors if the node has no
  PQ signing key instead of unpacking `None`.
- `select_kel_chains_for_block` uses `_kel_chain_tip()` to advance from a fused
  transaction’s confirming half for subsequent children.
