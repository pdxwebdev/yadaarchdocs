# Post-Quantum Cryptography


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

## 1. Algorithms and Parameters

| Purpose | Algorithm | Key / signature size |
| --- | --- | --- |
| v8 transaction & auth signatures | ML-DSA-65 (FIPS 204) | private seed 32 B or expanded 4,032 B; public 1,952 B; signature 3,309 B |
| P2P session key exchange | ML-KEM-768 | public 1,184 B; ciphertext 1,088 B; shared secret 32 B |
| Classical P2P ECDH | X25519 | 32 B key/share |
| Hashing / KDF | SHA-256, HKDF-SHA256 | 32 B outputs |
| Address encoding | Bech32m `yada1`, version 1 | hash = SHA-256(domain || 0x00 || public key) |

The node uses the `cryptography` Python package (`>=49,<51`) with ML-DSA and
ML-KEM primitives; the browser wallet uses `@noble/post-quantum` 0.8.0; the
ESP32 firmware uses `mldsa-native` with `MLD_CONFIG_PARAMETER_SET=65` and
`MLD_CONFIG_NO_RANDOMIZED_API`.

## 2. Key Derivation Hierarchy

```mermaid
flowchart TD
    M["Mnemonic / seed material"] --> S["PQ master seed<br/>HKDF-SHA256<br/>salt='yadacoin-pq-v1'<br/>info='yadacoin/mldsa-65/v1'"]
    S --> K["KEL seed at index n<br/>HKDF-SHA256<br/>salt='yadacoin-pq-kel-v1'<br/>info='yadacoin/pq-kel/v1:n'"]
    K --> P["ML-DSA-65 keypair<br/>deterministic keygen(seed)"]
    P --> R["ML-DSA public key (1,952 B)"]
    R --> A["yada1 address"]
    P --> X["Expanded secret key (4,032 B)"]
```

```mermaid
sequenceDiagram
    participant User as Wallet seed + SECOND_FACTOR
    participant KDF as HKDF-SHA256
    participant MLDSA as ML-DSA-65 keygen
    participant Addr as yada1 encoder

    User->>KDF: mnemonic || ":" || secondFactor
    KDF-->>User: masterSeed (32 B)
    User->>KDF: masterSeed || ":" || secondFactor + index info
    KDF-->>MLDSA: kelSeed (32 B)
    MLDSA->>MLDSA: deterministic keypair
    MLDSA-->>Addr: publicKey (1,952 B)
    Addr->>Addr: SHA-256("yadacoin/pq-address/v1" || 0x00 || pubkey)
    Addr-->>User: yada1 address
```

The exact derivation is mirrored in:

- `yadacoin/core/pqkeychain.py` / `pqcrypto.py`
- `plugins/passwordrotation/packages/core/src/pq.ts`
- `yadakeyeventwallet/src/shared/pqQr.js` / `pqTx.js`
- `yada-wallet/YADA/pq_wallet.cpp`

Cross-language vector tests assert identical seeds, public keys, addresses,
transaction hashes, and signatures.

## 3. Address Format

```text
yada1<bech32m(version=1 || sha256(domain || 0x00 || ml_dsa_public_key))>
```

- HRP: `yada`
- Witness/version byte: 1
- Hash: 32 bytes
- Checksum: Bech32m constant `0x2bc830a3`
- Address is stable across rotations; it identifies the KEL inception tag, not
  a single one-time key.

```mermaid
flowchart LR
    PK["ML-DSA public key<br/>1,952 bytes"] --> H["SHA-256<br/>(domain || 0x00 || PK)"]
    H --> B["version=1 || hash"]
    B --> C["5-bit conversion + Bech32m"]
    C --> A["yada1..."]
```

## 4. Signatures and Authorization

```mermaid
sequenceDiagram
    participant Client
    participant Tx as v8 Transaction
    participant Node

    Client->>Tx: Build preimage and SHA-256 hash
    Client->>Tx: Sign hash with p0 ML-DSA private key
    Client->>Tx: Sign hash with p1 rotation private key
    Client->>Node: POST /transaction [txn]
    Node->>Node: Derive p0 address from pq_public_key
    Node->>Node: Verify transaction id against hash and p0
    Node->>Node: Verify rotations[1] signature with p1 public key
    Node->>Node: Check KEL commitments + value + fork height
    Node-->>Client: accepted / error
```

- Transaction signing is **scheme-pure**: v7 uses secp256k1; v8 uses ML-DSA-65.
- Hybrid signatures are rejected unconditionally in both v7 and v8.
- Message-domain separation prevents cross-protocol replay (transaction,
  relationship, token permit, auth transcript, QR/key digest domains).

## 5. PQ Commitment Rules

```mermaid
stateDiagram-v2
    [*] --> Commitment: KEL inception / rotation
    Commitment --> Precommitted: pq key hash / pre key
    Precommitted --> Revealed: next key revealed in rotation[1].public_key
    Revealed --> Active: rotation accepted
    Active --> Superseded: next fused rotation
```

`Transaction.pq_committed_public_key()` reconciles candidate keys across block,
mempool, and batch history. Successor authorization accepts:

- a previously observed top-level PQ key,
- a revealed `rotations[i].public_key`, or
- a precommitted hash/address (`prerotated_key_hash`, `twice_prerotated_key_hash`).

Without precommitted-address recognition, a valid fused chain would incorrectly
raise `multiple conflicting ML-DSA commitments for this KEL identity`.

## 6. Seed vs Expanded Key Provisioning

The ML-DSA expanded private key is 4,032 bytes. Firmware can hold a 32-byte seed
and reconstruct the expanded key for signing; QR provisioning uses the expanded
key so the host can sign without needing the seed.

```mermaid
flowchart LR
    Seed["32-byte PQ seed"] --> Derive["HKDF / deterministic keygen"]
    Derive --> Sk["Expanded private key\n4,032 bytes"]
    Derive --> Pk["Public key\n1,952 bytes"]
    Sk --> QR["YADA-PQ1 multi-frame QR"]
    QR --> Host["Host wallet: reassemble + verify"]
    Host --> Sign["ML-DSA-65 sign"]
```

## 7. Cryptographic Boundaries

```mermaid
flowchart TD
    subgraph OnChain["Consensus / on-chain"]
        TX["Transaction signature<br/>ML-DSA-65"]
        KEL["KEL rotation signatures<br/>ML-DSA-65"]
        TOK["Token permit proof<br/>ML-DSA-65"]
        REV["Revocation / claim signatures"]
    end
    subgraph Transport["Transport"]
        P2PA["P2P mutual auth<br/>secp pre-fork / ML-DSA post-fork"]
        KEM["Session key<br/>X25519 + ML-KEM-768"]
    end
    subgraph Local["Local device"]
        PIN["PIN / second factor"]
        SEED["Seed storage"]
        HW["CYD mldsa-native"]
    end

    PIN --> SEED
    SEED --> HW
    HW -->|"YADA-PQ1"| TX
    KEM --> P2PA
    TX --> OnChain
```

## 8. Implementation Notes and Pitfalls

- `mldsa_native` requires `MLD_CONFIG_PARAMETER_SET=65` and
  `MLD_CONFIG_NO_RANDOMIZED_API` for deterministic keygen; the vendor
  `mldsa_native_config.h` must be available on the include path for nested
  `src/*.c` includes.
- Do not pass the 4,032-byte expanded key to a seed-only API; Noble's
  `getPublicKey` expects the expanded 4,032-byte secret key, while
  `ml_dsa65.keygen(seed)` takes the 32-byte seed.
- Always verify the reassembled QR key SHA-256 and derive the `yada1` address
  before accepting a scanned key.
- Keep a single in-memory copy of the expanded key, wipe it after use, and run
  keygen in a high-stack task on ESP32 (96 KB stack in the current firmware).
