# Testing, Integration Lab, and Release Pipeline

## 1. Test Pyramid

```mermaid
flowchart TD
    Unit["Unit tests<br/>tests/unittests/core, socket, plugins"] --> Cov["100% yadacoin.core coverage gate"]
    Scenarios["JSON scenario engine<br/>tests/integration/scenarios"] --> Runner["tests.integration.runner"]
    Browser["Playwright browser tests<br/>tests/integration/regnet"] --> Lab["Lab browser provider"]
    Live["Live regnet gates<br/>activation / soak / P2P KEM"] --> CI["Release pipeline"]
    Cov --> CI
    Runner --> CI
    Lab --> CI
```

| Layer | What it validates |
| --- | --- |
| Unit tests | Transaction/KEL/token/crypto state machines, edge cases, coverage |
| Scenario engine | Deterministic in-process server behavior and consensus actions |
| Regnet harness | Real nodes, MongoDB, TCP P2P, forks, mining, convergence |
| Playwright regnet | Real browser wallet, QR scanner, explorer, lab UI, announcements |
| Cross-language vectors | Python / C POC / JS identical keys, addresses, hashes, signatures |
| Hardware compile | Arduino ESP32 build + flashed binary |

## 2. Regnet Harness

```mermaid
flowchart LR
    H["RegnetCluster<br/>tests/integration/regnet/harness.py"] --> DB["MongoDB copied snapshot<br/>yadanet&lt;N&gt;"]
    H --> N4["Node 4 process"]
    H --> N1["Peer node process"]
    N4 <-->|"TCP P2P"| N1
    T["pytest test"] --> H
    T -->|"mine(count) / post_json / wait_converged"| N4
    T -->|"SQL assertions"| DB
```

Key helpers:

- `prepare(start_height, forks, window)` copies snapshot blocks and seeds KEL
  cache.
- `mine(count)` signs via secp KEL tip pre-fork or wallet-opener post-fork.
- `post_json(node, path, payload)` submits transactions.
- `wait_tip_at_least` / `wait_converged` assert propagation.
- `YADA_REGNET_FORK_OVERRIDES` moves activation heights close to the test tip.

## 3. Browser Scanner Automation

```mermaid
sequenceDiagram
    participant Test as pytest
    participant Vite as Vite dev server
    participant Browser as Chromium + Playwright
    participant App as capture.js / pqQr.js

    Test->>Test: generate deterministic PQ key + YADA-PQ1 frames
    Test->>Test: render each frame as QR SVG data URL
    Test->>Vite: start/yadakeyeventwallet
    Test->>Browser: open tests/pq-scanner-test.html
    Browser->>App: load frames sequentially
    App->>App: jsQR decodes frames -> assembler
    App-->>Test: serialized YADA-PQ1|FULL payload
    Test->>Test: parse/verify address + key parity
```

The Playwright harness uses the real `capture()`/jsQR/assembler code path. The
native `BarcodeDetector` path is used automatically when available on a device.

## 4. Cross-Language Vectors

```mermaid
flowchart LR
    Py["Python<br/>pqcrypto / pqaddress"] --> Vec["Fixed vector<br/>seed, public key, address, tx hash"]
    C["C POC<br/>mldsa-native"] --> Vec
    JS["JS noble<br/>pqQr.js / pqTx.js"] --> Vec
    Vec --> Test["tests/integration/test_pq_vectors.py<br/>tests/pqVectors.test.mjs"]
```

Fixed vector covers deterministic seed derivation, ML-DSA public key, `yada1`
address, v8 transaction hash, and ML-DSA signature verification across
Python/C/JS implementations.

## 5. CI / Release Pipeline

```mermaid
flowchart LR
    Tag["git tag vX.Y.Z"] --> Detect["Detect changed files"]
    Detect --> Tests["Run pytest<br/>100% core coverage"]
    Tests --> Images["Build multi-arch Docker images<br/>linux/amd64 + linux/arm64"]
    Tests --> Win["Windows PyInstaller build"]
    Images --> Manifest["Publish image manifest + GitHub release"]
    Win --> Smoke["Frozen YadaCoin.exe --help smoke"]
    Smoke --> Zip["Upload Windows ZIP asset"]
```

Release pipeline requirements:

- Python 3.9 compatibility: modules using PEP 604 annotations must include
  `from __future__ import annotations`.
- Docker/Windows build sync plugins from each plugin’s **latest tag**; plugin
  versions are independent (e.g., core `v14.0.x`, plugins `v1.1.0`).
- Windows build preflights `backend.mldsa_supported()` and
  `backend.mlkem_supported()`.
- PyInstaller spec bundles `VERSION`/`MIN_VERSION` into `_internal`; frozen
  `--help` smoke runs before zipping.
- Core and plugin release refs are immutable tags; release manifest pins
  commits in `docs/plugin_release_manifest.md`.

## 6. Fork Activation Runbook

```mermaid
timeline
    title v8 Activation Sequence
    T-30d : Upgrade all nodes : verify ML-DSA/ML-KEM preflight
    T-7d  : Regnet four-node soak : token activity + P2P handshakes
    T-1d  : Public testnet rehearsal : monitor P2P + mempool
    T-0   : Height 627000 : v8 blocks, PQ auth, ML-KEM required
    T+1d  : Verify explorer, pool payouts, wallet provisioning
```

Checklist:

1. `cryptography >=49,<51` installed in the node Python runtime; run preflight
   command for ML-DSA/ML-KEM.
2. Upgrade all controlled nodes before fork height; P2P rejects legacy
   handshakes at activation.
3. Verify pool node produces v8 coinbases and signs templates with PQ key.
4. Confirm clients can scan `YADA-PQ1` and submit v8 transactions before
   activation is needed.
