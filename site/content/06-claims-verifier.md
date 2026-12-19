# Claims, Revocations, Trust Lists, and Verifier Paths

## 1. Components

```mermaid
flowchart LR
    Issuer["Issuer / Credential Authority"] --> CA["Credential Announcement"]
    Holder["Holder Wallet"] --> VP["Verifiable Presentation / Claim"]
    CA --> CR["Claim Registry"]
    VP --> VER["Credential Verifier"]
    REV["Revocation Announcement"] --> CR
    TL["Trust List"] --> VER
    CR --> VER
    VER --> NODE["Node relationship validation"]
```

| Component | Role |
| --- | --- |
| `credentialannouncement.py` | Carries signed credential payloads on-chain |
| `claimannouncement.py` | Publishes claims/attestations |
| `revocationannouncement.py` | Revokes a credential/claim by identifier |
| `claim_registry.py` | Indexes claims/revocations and resolves issuer lineage |
| `credential_verifier.py` | Verifies credential signature, schema, issuer trust, and revocation |
| `trust_list.py` | Maintains trusted issuer/verifier anchors |

## 2. Verification Sequence

```mermaid
sequenceDiagram
    participant App as Verifier App
    participant Ver as CredentialVerifier
    participant Reg as ClaimRegistry
    participant Trust as TrustList
    participant Node as Node Consensus

    App->>Ver: verify credential / presentation
    Ver->>Reg: lookup issuer + claim id
    Reg-->>Ver: issuer record + issuance tx
    Ver->>Trust: is issuer trusted?
    Trust-->>Ver: trusted / untrusted / expired
    Ver->>Reg: check revocation status
    Reg-->>Ver: active / revoked
    Ver->>Ver: verify signature & schema
    Ver-->>App: result + reason
    Note over App,Node: Live on-chain registry reads are tied to block/KEL context
```

## 3. Claim / Revocation Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Issued: claim/credential mined
    Issued --> Verified: signature + issuer trust valid
    Issued --> Revoked: revocation announcement mined
    Verified --> Revoked: revocation announcement mined
    Revoked --> [*]
    Verified --> Expired: expiry height reached
    Expired --> [*]
```

- Revocations are keyed by credential/claim identifier and are monotonic once
  finalized.
- Issuer trust can be anchored in a trust list and checked deterministically by
  verifiers and node plugins.
- Credential attachment carriers are validated at block time; malformed
  announcements do not enter the registry.

## 4. Data Flow in a Node

```mermaid
flowchart TD
    TX["Transaction relationship<br/>claim / credential / revocation"] --> VERIFY["Transaction.verify"]
    VERIFY --> CHK["Relationship-specific validator"]
    CHK --> REG["ClaimRegistry / TrustList"]
    REG --> DB[(MongoDB)]
    DB --> API["Explorer / Wallet API"]
    API --> APP["Verifier UI / Site"]
```

## 5. Security Properties

- Signatures bind the issuer identity to the credential content.
- Revocation lookup must use the finalized block view (or explicit mempool
  policy); a reorg can revert a pending claim/revocation.
- Trust lists are policy, not consensus: two nodes can disagree on trusted
  issuers while still agreeing on chain inclusion.
- Never expose private credential material in logs or public relationship data.
