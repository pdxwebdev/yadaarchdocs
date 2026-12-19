# Custom Tokens and Permits

## 1. Model

Tokens are a deterministic ledger derived from v8 transaction relationships.
There are **no approve/transfer_from/allowance** operations. Delegated transfers
use owner-signed, one-time permits.

Supported operations:

| Operation | Actor | Purpose |
| --- | --- | --- |
| `create` | issuer | Create token metadata and supply policy |
| `transfer` | token holder | Direct balance transfer |
| `transfer_with_permit` | permit spender | Transfer from owner using an owner-signed permit |
| `mint` | minter | Increase supply up to `max_supply` |
| `burn` | holder | Decrease supply |
| `pause` / `unpause` | issuer | Stop/resume value-moving ops |

## 2. State Machine

```mermaid
stateDiagram-v2
    [*] --> Active: create
    Active --> Paused: pause (issuer)
    Paused --> Active: unpause (issuer)
    Active --> Active: transfer / transfer_with_permit / mint / burn
    Paused --> Paused: reject transfer / mint / burn / permit transfer
    Active --> [*]: max_supply exhausted / no further ops
```

Paused blocks: `transfer`, `transfer_with_permit`, `mint`, `burn`.
It does not block `pause`, `unpause`, or `create`.

## 3. Permit Validity

```mermaid
flowchart TD
    Permit["Owner-signed permit<br/>token_id, owner, spender, value,<br/>nonce, expires_at_block"] --> P1{"owner in on-chain KEL?"}
    P1 -->|"no"| R["Reject"]
    P1 -->|"yes"| P2{"proof verifies owner signature?"}
    P2 -->|"no"| R
    P2 -->|"yes"| P3{"block_index <= expires_at_block?"}
    P3 -->|"no"| R
    P3 -->|"yes"| P4{"nonce > last_nonce for (token, owner)?"}
    P4 -->|"no"| R
    P4 -->|"yes"| P5{"total transfers <= permit.value?"}
    P5 -->|"no"| R
    P5 -->|"yes"| P6{"owner balance >= total?"}
    P6 -->|"no"| R
    P6 -->|"yes"| A["Apply transfer + consume nonce"]
```

Permits are one-time: any successful use consumes the nonce, including partial
value use. A new permit requires a higher nonce.

## 4. Validation and Apply Pipeline

```mermaid
sequenceDiagram
    participant Tx as Transaction
    participant TState as TokenState.validate_block
    participant Ledger as TokenLedger
    participant Store as MongoDB

    Tx->>TState: relationship token operation
    TState->>TState: clone current state snapshot
    loop each txn in block order
        TState->>Ledger: validate operation + recipients/KEL
        Ledger->>Ledger: apply deltas to candidate state
    end
    TState-->>Tx: valid block
    TState->>Store: apply_block() writes token_events + balances
    Note over TState,Store: reorg -> reverse_from(block_index) replays events newest-first
```

```mermaid
erDiagram
    TOKENS ||--o{ TOKEN_BALANCES : has
    TOKENS ||--o{ TOKEN_EVENTS : emits
    TOKENS {
      string token_id PK
      string creator
      string minter
      string max_supply
      string total_supply
      string metadata_hash
      bool paused
      int created_block
    }
    TOKEN_BALANCES {
      string token_id PK
      string owner PK
      string balance
      int last_permit_nonce
    }
    TOKEN_EVENTS {
      string token_id PK
      int block_index PK
      string txn_id PK
      int seq PK
      string op
      string account
      string delta_balance
      string permit_owner
      int permit_nonce
    }
```

## 5. Operation Envelope

```json
{
  "relationship": {
    "token": {
      "op": "transfer_with_permit",
      "token_id": "ab12...",
      "owner": "yada1...",
      "transfers": [
        {"to": "yada1...", "value": "10"}
      ],
      "permit": {
        "token_id": "ab12...",
        "owner": "yada1...",
        "spender": "yada1...",
        "value": "25",
        "nonce": 3,
        "expires_at_block": 700000
      },
      "proof": {
        "public_key": "hex...",
        "signature": "base64..."
      }
    }
  }
}
```

## 6. Edge Cases and Invariants

- Duplicate transfers within one operation are allowed; total spend is checked
  against balance/permit value.
- `mint` and `transfer_with_permit` recipients must have an on-chain KEL
  inception; plain addresses are rejected.
- `create` validates the optional `minter` as an on-chain KEL inception.
- `max_supply` is optional; when set, `total_supply + amount <= max_supply`.
- Batch size, operation size, and fee-priority caps are enforced at transaction
  admission; takedown announcements are exempt.
- Reorg rollback reverses events in descending `(block_index, seq)` order.
