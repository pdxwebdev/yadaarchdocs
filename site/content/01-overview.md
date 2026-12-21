# YadaCoin Architecture: System Overview

This guide is a technical deep dive into the YadaCoin node, its post-quantum v8
transaction model, the key event log (KEL), tokens, verifier claims, client
applications, hardware wallet, and release/test infrastructure.

> Scope: YadaCoin v14 (Quadruple release), including immutable core tag
> `v14.0.1`/`v14.0.2` and independently versioned plugins.
>
> **Current v8 schema update (2026-12-21):** v8 transactions are serialized
> flat rather than rotation-array-based. The root carries the primary signer
> `public_key` and KEL hashes
> (`prev_public_key_hash`, `public_key_hash`, `prerotated_key_hash`,
> `twice_prerotated_key_hash`). The optional confirming half uses `confirming_*`
> fields (empty strings for single-step events). `pq_public_key` and the
> `|pq:<key>|` hash suffix were removed; PQ keys are carried in `public_key`
> (or branch relationship `public_key`) and ML-DSA verification is selected
> when the key is 1952 bytes. Internal rotation elements are never serialized.

## 1. Release Themes

| Theme | What changed |
| --- | --- |
| PQ transactions | Version 8 transactions are signed with ML-DSA-65; v7 secp transactions remain valid |
| Flat v8 schema | Version 8 serialized root carries KEL hash fields directly; no rotations array, no `pq_public_key`, no `|pq:|` suffix |
| P2P security | ML-DSA-65 auth and X25519 + ML-KEM-768 session keys at the v8 fork |
| Custom tokens | Permits-only token model with a deterministic ledger and reorg rollback |
| Verifier/claims | Credential claims, revocations, trust lists, and verifier carriers |
| Clients & hardware | Password/event wallet, explorer, scroller, pool, QR SDK, ESP32 CYD firmware |

## 2. System Context (C4-style)

```mermaid
flowchart LR
    subgraph Client["Client Layer"]
        PW["Password / Event Wallet<br/>React + noble post-quantum"]
        HW["YadaCoin Hardware Wallet<br/>ESP32 CYD + mldsa-native"]
        SC["Scroller / Site App"]
        EX["Chain Explorer"]
        LAB["Integration Lab UI"]
    end

    subgraph Node["YadaCoin Node"]
        HTTP["Tornado HTTP API<br/>/transaction /get-height"]
        WS["P2P WebSocket Server"]
        CONS["Consensus Engine<br/>Block verify + KEL + tokens"]
        MP["Mining Pool / Stratum"]
        PLUG["Plugin Host"]
    end

    subgraph Data["Data Layer"]
        MONGO[("MongoDB<br/>blocks, key_event_log,<br/>token_state, miner_transactions")]
        FILES["Config / keys / logs"]
    end

    subgraph Net["Peer Network"]
        PEER["Other YadaCoin Nodes"]
        POOL["Mining Pools"]
    end

    PW -->|"HTTP /transaction"| HTTP
    SC -->|"HTTP /transaction"| HTTP
    EX -->|"HTTP API"| HTTP
    LAB -->|"HTTP + Playwright"| HTTP
    HW -->|"YADA-PQ1 QR frames"| PW
    HTTP --> CONS
    WS --> CONS
    MP --> CONS
    CONS --> MONGO
    PLUG --> HTTP
    PLUG --> WS
    WS <-->|"X25519 / X25519+ML-KEM-768<br/>ML-DSA auth"| PEER
    MP <-->|"Stratum / get-work"| POOL
    CONS --> FILES
```

## 3. Runtime Topology

```mermaid
flowchart TD
    subgraph NodeProcess["node process"]
        APP["app.py<br/>startup + fork overrides"]
        HTTPH["HTTP handlers"]
        P2P["NodeRPC / NodeSocketClient"]
        KEL["KeyEventLog + KeyRotationManager"]
        TOK["TokenState / TokenLedger"]
        CLAIM["ClaimRegistry + TrustList"]
        PLUG["pkgutil plugin discovery<br/>plugins/&lt;name&gt;/__init__.py"]
    end

    APP --> HTTPH
    APP --> P2P
    P2P --> KEL
    HTTPH --> KEL
    HTTPH --> TOK
    HTTPH --> CLAIM
    PLUG --> HTTPH
    PLUG --> P2P
    TOK --> MONGO[(MongoDB)]
    KEL --> MONGO
    CLAIM --> MONGO
```

The node loads plugins by importing `plugins.<name>` and reading its exported
`HANDLERS` list. Each plugin is its own repository/version. For example:

- `nodeapi` exposes `/get-height`, `/transaction`, `/mine-block`, announcements.
- `keyrotation` exposes `/kel-unlock` and `/key-rotation/derived-child-key`.
- `passwordrotation` serves the browser wallet and site-branch API.
- `integrationlab` runs regnet scenarios and Playwright browser tests.
- `archdocs` (this repository) serves this documentation at `/archdocs/`.

## 4. Consensus Pipeline

```mermaid
sequenceDiagram
    participant C as Client
    participant H as HTTP /transaction
    participant M as Mempool
    participant B as Block Factory
    participant V as Block.verify / Consensus
    participant DB as MongoDB

    C->>H: POST [signed txn JSON]
    H->>V: txn.verify(check_kel, check_multi_rotation)
    V-->>H: accepted / error
    H->>M: miner_transactions upsert
    B->>M: select eligible txns
    B->>B: build coinbase + KEL ordering
    B-->>C: block mined
    B->>V: block.verify()
    V->>V: signatures, KEL, token state, fork gates
    V->>DB: blocks insert, token state apply
    M->>DB: remove included txns
```

Key principles:

- **Transaction-level authorization**: YadaCoin signs the transaction, not each
  input. The signer must be authorized for all inputs (KEL-wide spend in v8).
- **Height-gated upgrades**: forks are evaluated from block height; regnet
  overrides are applied through `YADA_REGNET_FORK_OVERRIDES`.
- **Deterministic state**: KEL and token state validation are deterministic on
  block replay; reorgs undo token events by `(block_index, seq)`.

## 5. Fork Schedule

| Constant | Height | Purpose |
| --- | ---: | --- |
| `KEL_PROTOCOL_REVERIFY_FORK` | 605075 | KEL protocol re-verification / index migration |
| `KEL_MULTI_ROTATION_FORK` | 627000 | v8/PQ flat tx model, ML-DSA auth |
| `ML_KEM_FORK` | 627000 | Require ML-KEM-768 in P2P handshakes |
| `KEL_ROTATION_PAIR_REMOVAL_FORK` | 1000000000 | Dormant future removal of legacy pair flow |

At activation, a miner without ML-DSA or a node without ML-KEM fails fast at
startup rather than silently stalling. All nodes must be upgraded before the
fork height.

## 6. Repository & Plugin Map

```mermaid
mindmap
  root((YadaCoin))
    Core
      Consensus
      KEL
      Tokens
      PQ crypto
    Networks
      Node P2P
      Pool
      Mining
    Clients
      Event Wallet
      Password Rotation
      Scroller
      Explorer
      Chain Explorer UI
    Hardware
      CYD Firmware
      mldsa-native
      QR Provisioning
    Docs & Lab
      Architecture Docs
      Integration Lab
      API Docs
```

## 7. Source Map

| Path | Responsibility |
| --- | --- |
| `yadacoin/core/transaction.py` | Transaction model, signatures, v8 hash, KEL slots |
| `yadacoin/core/block.py` | Block construction/verification, KEL chain selection, rewards |
| `yadacoin/core/keyeventlog.py` | KEL state machine, parent resolution, chain flags |
| `yadacoin/core/keyrotation.py` | Secp/PQ derivation, U/C/v8 transition builders |
| `yadacoin/core/pqv8.py` | ML-DSA-65 transaction builders and verification |
| `yadacoin/core/dualrotation.py` | Rotation element schema and validation |
| `yadacoin/core/tokenoperation.py` | Token operation parsing, permits, ledger |
| `yadacoin/core/tokenstate.py` | Block-scoped validation, persistence, reorg rollback |
| `yadacoin/core/pqaddress.py` | Bech32m `yada1` address codec |
| `yadacoin/tcpsocket/` | P2P handshake, KEM negotiation, mutual auth |
| `plugins/` | Independent plugin repositories |
| `tests/integration/` | Scenario engine, regnet harness, Playwright gates |
