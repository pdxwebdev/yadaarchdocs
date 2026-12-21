# Clients, Wallet UI, and Hardware Wallet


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

## 1. Client Inventory

| Client | Repo | Role |
| --- | --- | --- |
| Event / Eye Wallet | `yadakeyeventwallet` | React/Vite wallet; scans QR keys, signs v8 PQ spends, deploys/rotates |
| Local Wallet UI plugin | `yadacoinwallet` | Static UI bundle served at `/wallet/` from the node |
| Password Rotation | `plugins/passwordrotation` | Client-side site-branch identity/password rotation, PQ signing helpers |
| Scroller | `plugins/fileannouncement/demos/yadascrollerdemo` | Media purchase UI, node-paid flow |
| Chain Explorer | `plugins/chainexplorer` | v8/PQ block/tx/address presentation |
| Hardware Wallet | `yada-wallet` | ESP32 CYD Arduino firmware; ML-DSA key provisioning |

## 2. Browser Wallet Scanner Pipeline

```mermaid
flowchart TD
    CAM["Phone/Browser Camera<br/>640x480 constraints"] --> V["<video> frame"]
    V --> NAT{"BarcodeDetector available?"}
    NAT -->|"yes"| ND["Native QR decode"]
    NAT -->|"no / miss"| CAN["Canvas draw (max 512px)"]
    CAN --> JSQR["jsQR byte scan"]
    ND --> FRAME["YADA-PQ1 frame string"]
    JSQR --> FRAME
    FRAME --> ASM["PQFrameAssembler"]
    ASM -->|"incomplete"| LOOP["wait 20ms and capture next frame"]
    LOOP --> V
    ASM -->|"complete"| VERIFY["Verify CRC32 + SHA-256 + address"]
    VERIFY --> KEY["Expanded ML-DSA key + metadata"]
```

Performance optimizations in the current app:

- Read directly from the `<video>` element; never round-trip a PNG data URL
  through `react-webcam.getScreenshot()` on the hot path.
- Use the native `BarcodeDetector` API first (hardware/native decoding).
- Fallback jsQR runs at max 512 px with inversion fallback only every 4th miss.
- Capture retry cadence is ~20 ms; the device cycles frames at 600 ms.

## 3. FW / QR Provisioning Protocol (`YADA-PQ1`)

```mermaid
sequenceDiagram
    participant HW as ESP32 Firmware
    participant Scan as Browser Scanner
    participant Node as YadaCoin Node

    HW->>HW: derive master seed from mnemonic + PIN/sf
    HW->>HW: HKDF KEL seed(index) -> ML-DSA-65 keygen
    HW->>Scan: H frame (session, total, alg, rotation, digest)
    HW->>Scan: M frame (yada1 address + pre/twice/prev commitments)
    loop 21 chunks of 192 bytes (4,032-byte expanded key)
        HW->>Scan: D frame (index/total, base64url payload, crc32)
    end
    Scan->>Scan: reassemble keys, verify CRC + full SHA-256 + yada1 address
    Scan->>Node: POST /transaction (v8 init / spend)
```

Frame schema:

```text
YADA-PQ1|H|<session>|<total>|<alg>|<rotation>|<length>|<sha256_b64url>
YADA-PQ1|M|<session>|<address>|<prerotated>|<twice_prerotated>|<prev>
YADA-PQ1|D|<session>|<index>/<total>|<payload_b64url>|<crc32_hex>
```

- Default: 192 raw bytes per chunk => 4,032 / 192 = 21 data frames + 2 headers =
  **23 frames**.
- Scanner accepts frames in any order; duplicate frames are ignored.
- Firmware header displays `PQ QR R<n> <frame>/<total>`, auto-advances frames
  every 600 ms, and Next/Prev switches rotation index.
- Backlight timeout is suspended while PQ provisioning view is active.

## 4. ESP32 CYD Firmware

```mermaid
flowchart TD
    Boot["YADA.ino setup()"] --> Menu["Wallet Selector<br/>YadaCoin Secp / BSC / Bitcoin / Base / YadaCoin PQ"]
    Menu --> PQ["YadaCoin PQ mode"]
    PQ --> Seed["Derive master seed<br/>mnemonic + PIN"]
    Seed --> Task["FreeRTOS 96KB stack task<br/>HKDF + 3x ML-DSA keygen"]
    Task --> Frames["Build H / M / D frames<br/>base64url + CRC32 + SHA256"]
    Frames --> Screen["TFT_eSPI QR renderer<br/>auto-advance + R#/chunk title"]
    Screen --> Scan["Browser app scans 23 frames"]
```

Key implementation details:

- `mldsa-native` is compiled from a vendored monolithic C source;
  `pq_mldsa.c` defines `MLD_CONFIG_PARAMETER_SET=65` and
  `MLD_CONFIG_NO_RANDOMIZED_API`.
- `mldsa_native_config.h` must be copied/located under both the vendor root and
  `src/` for Arduino's nested include resolution.
- Firmware `pq_wallet.cpp` implements Bech32m encoding, HKDF-SHA256 via mbedTLS,
  expanded key derivation, and frame assembly.
- Keygen runs off the Arduino loop task to avoid stack overflow.

## 5. App-Side PQ Spend Flow

```mermaid
sequenceDiagram
    participant User
    participant App as YadaEye Wallet
    participant Node as Node /transaction

    User->>App: scan PQ QR frames
    App->>App: reassemble key + check rotation <= KEL length
    alt wallet not initialized
        App->>Node: GET /get-height
        alt current < v8_activation_height
            App-->>User: show PQ Activation Pending; stop retrying
        else fork active
            App->>Node: POST v8 initialization tx
        end
    end
    User->>App: enter recipient + amount
    App->>App: select UTXOs, build v8 PQ transaction
    App->>App: sign hash with ML-DSA-65
    App->>Node: POST [signed txn]
    Node-->>App: accepted / error
```

## 5.1 Canonical v8 Transaction Shape in Clients

Browser, password, and hardware-guided clients emit rotation-only v8 JSON: the
transaction root carries no `public_key_hash`, `prerotated_key_hash`,
`twice_prerotated_key_hash`, or `prev_public_key_hash`. Those four fields live
on each `rotations[]` element, including `prev_public_key_hash` linking element
*i* to element *i−1* (or the tip for element 0). A wallet PQ initialization or
off-chain password branch step uses a single-element `rotations` array; fused
KEL advances use two elements and sign `rotations[1]` with its revealed
ML-DSA key.

The JS/TS `buildAndSignPQV8Txn` helpers still accept legacy root-field inputs
for compatibility, synthesize/link the rotation elements, and omit the root
hashes from emitted v8 JSON. Their hash preimages match the Python node
(`buildPQV8TxHash`); single-element rotations omit the duplicate rotation
fragment, while fused two-element rotations preserve existing vectors.
`Transaction.from_dict()` on the node accepts legacy root-field v8 documents
for migration and rejects conflicting root/rotation values.

## 6. Local Node Wallet UI Deployment

`yadakeyeventwallet/build.sh` runs `yarn build`, then:

1. `rsync` of `dist/` into `/home/t/yadacoin/plugins/yadacoinwallet/web/`.
2. Copies `dist/index.html` to `templates/wallet.html`.

The local node plugin serves the static bundle at `/wallet/`. After rebuilding,
hard-refresh the page to avoid cached old asset hashes. The production bundle
excludes the scanner test harness; the harness lives under `tests/` and is
served by Vite dev server in Playwright tests.

## 7. Client Compatibility Matrix

```mermaid
flowchart LR
    V7["Legacy Secp QR<br/>WIF|pre|twice|prev|rotation"] -->|"Scan"| Legacy["v7 secp wallet path"]
    PQ["YADA-PQ1 multi-frame QR"] -->|"Scan"| PQPath["v8 ML-DSA wallet path"]
    Legacy -->|"send"| V7Tx["v7 transaction"]
    PQPath -->|"send"| V8Tx["v8 fused / PQ transaction"]
    V8Tx --> Node
    V7Tx --> Node
```
