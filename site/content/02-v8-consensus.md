# v8 Consensus, Fused Rotations, and the KEL Walk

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

```mermaid
classDiagram
    class Transaction {
      +int time
      +str id
      +str hash
      +int version
      +str public_key
      +str pq_public_key
      +str public_key_hash
      +str prerotated_key_hash
      +str twice_prerotated_key_hash
      +str prev_public_key_hash
      +int counter
      +Input[] inputs
      +Output[] outputs
      +KELRotationElement[] rotations
      +to_dict()
      +expand_multi_rotation_events()
    }
    class KELRotationElement {
      +str public_key_hash
      +str prerotated_key_hash
      +str twice_prerotated_key_hash
      +str public_key
      +str signature
    }
    Transaction "1" o-- "0..2" KELRotationElement : rotations
    Transaction "1" o-- "*" Input
    Transaction "1" o-- "*" Output
```

`MAX_ROTATIONS_PER_TXN = 2`. A fused v8 event has:

- `rotations[0]`: unconfirmed half (carries inputs, outputs, relationship).
- `rotations[1]`: confirming half (empty inputs/outputs/relationship, reveals
  `p1` and its ML-DSA signature).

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

The v8 hash appends `|pq:<pqPublicKey>|`; `rotations[1]` and any later element
sign the same transaction hash. The first rotation is covered by the top-level
transaction signature.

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
with `rotations` as a confirming-capable KEL event.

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
