# P2P Network and Handshake Architecture

## 1. Transport Layers

```mermaid
flowchart TD
    APP["NodeRPC / NodeSocketClient"]
    FRAME["Tornado WebSocket / JSON-RPC frames"]
    AES["AES-256-GCM stream encryption"]
    KDF["HKDF-SHA256 session key"]
    X["X25519 ECDH"]
    KEM["ML-KEM-768 (post-fork)"]
    AUTH["Mutual handshake auth<br/>secp pre-fork / ML-DSA-65 post-fork"]

    APP --> FRAME --> AES --> KDF
    KDF --> X
    KDF --> KEM
    AUTH --> KDF
```

The encrypted session is always X25519-based pre-fork. At/after `ML_KEM_FORK`,
the handshake requires ML-KEM-768 and derives a hybrid key:

```text
IKM = X25519_shared (32 B) || ML-KEM_shared (32 B)
key = HKDF-SHA256(IKM, salt=challenge, info="yadacoin-p2p-session-v6")
```

## 2. Full Handshake Sequence

```mermaid
sequenceDiagram
    participant C as NodeSocketClient
    participant S as Remote NodeRPC

    C->>S: connect {peer info, ecdh_public_key, [kem_public_key]}
    S->>S: check ML-KEM requirement at height
    alt post-fork
        S->>S: require ML-KEM-768; encapsulate against client KEM pub
    end
    S-->>C: connected {server ecdh pub, server KEM ct, server identity, server signed auth}
    C->>C: verify server signature + transcript
    C->>S: request_sig (signed challenge + auth fields)
    S->>S: verify client signature
    S-->>C: sig_response / connected state
    Note over C,S: Session cipher = X25519 (+ ML-KEM-768) -> AES-256-GCM
```

### Auth transcript binding

```mermaid
flowchart LR
    Base["client addr + server addr +<br/>KEL tips + challenge"]
    Auth["server auth scheme<br/>(empty pre-fork, mldsa65 post-fork)"]
    KEMF["client_kem_pub + server_kem_ct<br/>(only if both present)"]
    Sig["ML-DSA / secp signature"]

    Base --> T["auth_transcript"]
    Auth --> T
    KEMF --> T
    T --> Sig
```

The KEM fields are included **only when both client KEM public key and server
ciphertext are present**. A legacy peer ignores the offered key and returns no
ciphertext; including one-sided fields would create a different transcript and
cause `server signature invalid`.

## 3. Fork-Aware Behavior

```mermaid
stateDiagram-v2
    [*] --> Legacy: height < ML_KEM_FORK
    Legacy --> Legacy: X25519 + secp auth
    Legacy --> Hybrid: height >= fork and client offers ML-KEM
    Hybrid --> Hybrid: X25519 + ML-KEM-768 + ML-DSA-65 auth
    Legacy --> Rejected: post-fork without ML-KEM
```

- **Client side**: KEM key offers are gated to `CHAIN.ml_kem_fork_active(height)`.
  Pre-fork, v14 clients send no KEM key so they interoperate with both older
  and newer peers over legacy X25519.
- **Server side**: accepts an offered KEM key for backward compatibility with
  already-updated v14 peers, and enforces ML-KEM at/after the fork.
- **P2P auth**: pre-fork uses secp signatures; at/after the fork uses
  `PQ_AUTH_SCHEME = "mldsa65"` and ML-DSA-65 verification.

## 4. Node / Peer State Machine

```mermaid
flowchart TD
    A["Connect"] --> B{"Handshake auth valid?"}
    B -->|"no"| X["Close stream / mark peer unreachable"]
    B -->|"yes"| C["Negotiate cipher"]
    C --> D["Exchange block / txn subscriptions"]
    D --> E{"New block / txn"}
    E -->|"propagate"| F["Verify and gossip"]
    E -->|"sync request"| G["Send missing blocks / mempool"]
    F --> D
    G --> D
    D --> H["Peer disconnect / rotate"]
    H --> A
```

## 5. Auth Ratchet and KEL Transition

The P2P mutual-auth key is derived from the node's KEL chain. At v8 transition:

1. The final secp U/C pair commits `PQ0` and `PQ1`.
2. The flat v8 successor (signed by `PQ0`) carries root fields p0→p1→p2→p3 and,
   when present, the confirming half p1→p2→p3→p4 in `confirming_*` fields.
3. Future auth uses `PQ1` (the confirming-half signer) as the current signer and
   commits `PQ2`, `PQ3`.

```mermaid
flowchart LR
    K["Secp KEL tip"] --> U["U: pre=K+1 twice=PQ0"]
    U --> C["C: pre=PQ0 twice=PQ1"]
    C --> V["Flat v8: pkh=PQ0 pre=PQ1 twice=PQ2<br/>confirming pkh=PQ1 ..."]
    V --> P["P2P auth signer = PQ1"]
```

## 6. Failure Modes

| Symptom | Cause | Fix |
| --- | --- | --- |
| `server signature invalid` between v14 and old peer | one-sided KEM transcript mismatch | include KEM fields only when both sides present; gate client KEM offer to fork |
| peer disconnects at activation | peer missing ML-KEM or ML-DSA | upgrade all nodes before fork; startup fail-fast checks dependencies |
| `ML-KEM required at this height` | post-fork handshake without KEM | upgrade node's cryptography/OpenSSL; verify `mlkem_supported()` |
| handshake stalls pre-fork | ML-DSA unavailable / wrong auth scheme | check `mldsa_supported()`, `PQ_AUTH_SCHEME`, KEL auth state |
