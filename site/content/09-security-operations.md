# Security Model, Threat Boundaries, and Operations

## 1. Trust Boundaries

```mermaid
flowchart TD
    subgraph Untrusted["Untrusted"]
        Peer["Remote P2P peer"]
        Client["Browser / wallet client"]
        QR["Camera image / QR frames"]
        PoolWorker["Mining worker"]
    end
    subgraph Trusted["Node boundary"]
        API["HTTP API"]
        Auth["Mutual P2P auth + session cipher"]
        Cons["Consensus verification"]
        KEL["KEL state machine"]
    end
    subgraph Secrets["Secret material"]
        Seed["Wallet seed / PIN"]
        PQKey["ML-DSA private key"]
        Mongo["MongoDB credentials"]
    end

    Peer --> Auth
    Client --> API
    QR --> Client
    PoolWorker --> API
    API --> Cons
    Cons --> KEL
    Client --> Seed
    Seed --> PQKey
    Cons --> Mongo
```

- All transactions are verified before mempool admission and again in block
  validation; relationship-triggered validators (tokens, claims, announcements)
  run at block scope.
- P2P traffic is encrypted and mutually authenticated; post-fork auth is
  ML-DSA-65 and session keys are X25519 + ML-KEM-768.
- Browser QR scanning treats frames as untrusted input: CRC, full SHA-256,
  address derivation, and rotation-vs-KEL checks are enforced before signing.

## 2. Known Risk / Mitigation Matrix

| Risk | Mitigation |
| --- | --- |
| PQ algorithm unavailable on host | startup fail-fast checks for ML-DSA/ML-KEM; explicit error text |
| Mixed-version peers at fork | upgrade all nodes before activation; P2P enforces KEM/PQ auth at fork |
| KEL fused-parent orphan | parent resolution expands fused tx and links confirming half; event-aware block walk |
| Precommitted key rejected as conflict | commitment successor check recognizes precommitted hashes/addresses |
| Announcement over-funded / no change | spent-filtered UTXO selection + change output to successor tip |
| PQ initialization treated as secp | dedicated v8 initialization branch; pre-fork height check stops retry loop |
| QR camera misses frames | native BarcodeDetector + optimized jsQR + device 600 ms frame cadence |
| Device sleeps mid-scan | backlight timeout disabled during PQ provisioning |
| Release plugin drift | independent plugin tags; sync script pins latest tags; manifest records commits |

## 3. P2P Security Notes

```mermaid
sequenceDiagram
    participant A as Node A
    participant B as Node B

    A->>B: ephemeral X25519 + ML-KEM-768 public keys
    B-->>A: X25519 pub + ML-KEM ciphertext
    A->>A: derive X25519 || ML-KEM shared secret
    B->>B: derive X25519 || ML-KEM shared secret
    A->>B: signed auth transcript
    B->>A: signed auth transcript
    Note over A,B: AES-256-GCM stream with counter-based nonce
```

Pre-fork sessions are legacy X25519; recorded pre-fork traffic is not
post-quantum confidential. Post-fork sessions are hybrid and require ML-KEM.
Hybrid signatures are never accepted for v7/v8 transactions or KEL rotations.

## 4. Operational Diagnostics

```mermaid
flowchart TD
    A["Node issue"] --> B{"Can node start?"}
    B -->|"no / fatal PQ"| C["Check cryptography/OpenSSL<br/>ML-DSA + ML-KEM preflight"]
    B -->|"yes"| D{"Peers authenticate?"}
    D -->|"no"| E["Check fork height, KEM offer gating,<br/>auth transcript / KEL state"]
    D -->|"yes"| F{"Blocks/mining normal?"}
    F -->|"no"| G["Check KEL chain selection,<br/>mempool, PQ signing key, coinbase"]
    F -->|"yes"| H["Inspect mempool / token state /<br/>relationship validators"]
```

### Useful health checks

```bash
python -c "from cryptography.hazmat.backends.openssl.backend import backend; from cryptography.hazmat.primitives.asymmetric import mldsa, mlkem; print(backend.mldsa_supported(), backend.mlkem_supported())"
curl -s http://127.0.0.1:8000/get-height
```

### Deployment safety

- Back up `/etc/yadacoin/docker-compose.yml`, config, and DB before upgrading.
- Preserve local compose mounts; rebuild/restart `yada-node` from the pinned
  core tag and pinned plugin tags.
- On container hosts, verify `/app` is the intended bind mount or image content,
  and do not mount an empty `/plugins` over bundled plugins.
- Monitor pool stratum jobs, P2P handshake logs, and block propagation after
  activation.

## 5. Remaining Production Gates

- Independent security audit and closure of high-severity findings.
- 24-hour multi-node soak with sustained token/PQ traffic.
- Public testnet activation rehearsal at the real fork height.
- Physical ESP32 hardware-in-the-loop validation (QR scan, keygen latency,
  memory/stack headroom, device readback parity).
