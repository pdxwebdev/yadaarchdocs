# Masternode Operator Fork Runbook

## 1. Existing Masternodes At The v8 Fork

Existing dynamic masternode registrations remain valid across the v8 fork.
Historical announcements and their 5,000 YDA collateral UTXOs are loaded from
the chain; **re-registration is not required** solely for the fork.

```mermaid
flowchart TD
    A["Existing masternode<br/>registration + collateral UTXO"] --> B["Backup config, DB, compose files"]
    B --> C["Upgrade core to v14.0.3+<br/>matching plugin tags"]
    C --> D{"ML-DSA and ML-KEM available?"}
    D -->|"no"| E["Upgrade cryptography >=49,<51<br/>or use v14 Docker image"]
    D -->|"yes"| F["Restart node before block 627000"]
    F --> G["Verify P2P auth, sync, block propagation"]
    G --> H["Keep collateral UTXO unspent<br/>operate normally"]
```

## 2. Upgrade Checklist

1. **Back up** config, MongoDB, and any local compose/custom files.
2. Update node core to **v14.0.3** or later v14 patch and plugin releases to
   their own latest tags (plugins are independently versioned).
3. Verify PQ runtime:
   ```bash
   python -c "from cryptography.hazmat.backends.openssl.backend import backend; from cryptography.hazmat.primitives.asymmetric import mldsa, mlkem; print(backend.mldsa_supported(), backend.mlkem_supported())"
   ```
   Both values must be `True`.
4. Restart before **block 627000**. At/after the fork:
   - block signatures and v8 transactions are ML-DSA-65,
   - P2P requires ML-KEM-768 + ML-DSA-65 auth,
   - legacy pre-fork X25519 peers are not accepted post-fork.
5. Do not spend or sweep the 5,000 YDA collateral UTXO; spending deactivates the
   masternode. Preserve the collateral address private key.
6. For `/etc/yadacoin` bind-mount deployments, preserve local compose files and
   update the checkout to the pinned tag; do not mount an empty `/plugins` over
   the bundled plugin directory.

## 3. After-Fork Announcements

Existing announcements remain recognized. If you intentionally need to
re-announce or update host/port/collateral settings after 627000:

```mermaid
sequenceDiagram
    participant Operator
    participant Form as /node-announce
    participant Node as Upgraded Node
    participant Net as P2P Network

    Operator->>Form: authenticate + enter collateral data
    Form->>Node: advance/verify v8 PQ KEL state
    Node->>Node: build v8 PQ announcement
    Node->>Net: broadcast transition + announcement
    Note over Node,Net: collateral output = 5000 YDA to dedicated address
```

- `/node-announce` builds a v8 PQ transaction after the fork (v7 before it).
- The node and plugins must be upgraded; a pre-fork or PQ-unavailable node
  returns an activation/PQ error instead of submitting a malformed tx.
- Masternode rewards pay both legacy secp identities and `yada1` PQ identities.

## 4. Verification Signals

- `/get-height` shows expected height and `v8_activation_height`.
- Logs show `X25519 + ML-KEM-768` and `ML-DSA-65` mutual auth after the fork.
- Blocks propagate to peers; no repeated `ML-KEM required at this height`.
- No fatal `ML-DSA unavailable`/`PQ key generation failed` startup errors.
