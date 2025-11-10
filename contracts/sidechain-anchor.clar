(define-constant ERR-NOT-AUTHORIZED u100)
(define-constant ERR-INVALID-PROOF u101)
(define-constant ERR-REPLAY-ATTACK u102)
(define-constant ERR-SIDECHAIN-NOT-FOUND u103)
(define-constant ERR-INVALID-ANCHOR-TIMESTAMP u104)
(define-constant ERR-MERKLE-ROOT-MISMATCH u105)
(define-constant ERR-INVALID-SIDECHAIN-ID u106)
(define-constant ERR-ANCHOR-ALREADY-EXISTS u107)
(define-constant ERR-INVALID-PROOF-DEPTH u108)
(define-constant ERR-INVALID-LEAF-HASH u109)
(define-constant ERR-ANCHOR-FREQUENCY u110)
(define-constant ERR-MAX-ANCHORS-EXCEEDED u111)
(define-constant ERR-INVALID-STATE-HASH u112)
(define-constant ERR-PERMISSION-DENIED u113)
(define-constant ERR-SIDECHAIN-ALREADY-EXISTS u114)

(define-data-var next-anchor-id uint u0)
(define-data-var max-anchors uint u5000)
(define-data-var anchor-frequency uint u100)
(define-data-var authority-contract (optional principal) none)
(define-data-var current-merkle-root (buff 32) 0x00)

(define-map sidechains
  principal
  {
    id: uint,
    owner: principal,
    latest-root: (buff 32),
    anchor-count: uint,
    created-at: uint
  }
)

(define-map anchors
  uint
  {
    sidechain-id: uint,
    merkle-root: (buff 32),
    state-hash: (buff 32),
    timestamp: uint,
    anchorer: principal,
    proof-depth: uint,
    is-finalized: bool
  }
)

(define-map anchor-nonces
  { sidechain-id: uint, timestamp: uint }
  bool
)

(define-read-only (get-sidechain (owner principal))
  (map-get? sidechains owner)
)

(define-read-only (get-anchor (id uint))
  (map-get? anchors id)
)

(define-read-only (get-current-merkle-root)
  (var-get current-merkle-root)
)

(define-read-only (is-anchor-finalized (id uint))
  (match (map-get? anchors id)
    anchor (get is-finalized anchor)
    false
  )
)

(define-private (validate-principal (p principal))
  (if (not (is-eq p 'SP000000000000000000002Q6VF78))
    (ok true)
    (err ERR-NOT-AUTHORIZED)
  )
)

(define-private (validate-merkle-proof (leaf (buff 32)) (proof (list 32 (buff 32))) (root (buff 32)))
  (let (
    (depth (len proof))
    (calculated-root (fold
      verify-merkle-step
      proof
      { current: leaf, target: root, idx: u0 }
    ))
  )
    (if (and (<= depth u32) (is-eq (get current calculated-root) root))
      (ok true)
      (err ERR-INVALID-PROOF)
    )
  )
)

(define-private (verify-merkle-step (sibling (buff 32)) (state { current: (buff 32), target: (buff 32), idx: uint }))
  (let (
    (is-left (mod (get idx state) u2))
    (left (if (is-eq is-left u0) (get current state) sibling))
    (right (if (is-eq is-left u0) sibling (get current state)))
    (new-hash (sha256 (concat left right)))
    (new-idx (+ (get idx state) u1))
  )
    { current: new-hash, target: (get target state), idx: new-idx }
  )
)

(define-private (validate-anchor-timestamp (ts uint))
  (if (>= ts block-height)
    (ok true)
    (err ERR-INVALID-ANCHOR-TIMESTAMP)
  )
)

(define-private (prevent-replay (sidechain-id uint) (ts uint))
  (let (
    (key { sidechain-id: sidechain-id, timestamp: ts })
    (exists (map-get? anchor-nonces key))
  )
    (if (is-none exists)
      (begin
        (map-set anchor-nonces key true)
        (ok true)
      )
      (err ERR-REPLAY-ATTACK)
    )
  )
)

(define-private (validate-sidechain-id (id uint))
  (if (> id u0)
    (ok true)
    (err ERR-INVALID-SIDECHAIN-ID)
  )
)

(define-private (validate-proof-depth (depth uint))
  (if (and (> depth u0) (<= depth u32))
    (ok true)
    (err ERR-INVALID-PROOF-DEPTH)
  )
)

(define-private (validate-state-hash (hash (buff 32)))
  (if (is-eq (len hash) u32)
      (ok true)
      (err ERR-INVALID-STATE-HASH)
  )
)

(define-public (set-authority-contract (contract-principal principal))
  (begin
    (try! (validate-principal contract-principal))
    (asserts! (is-none (var-get authority-contract)) (err ERR-NOT-AUTHORIZED))
    (var-set authority-contract (some contract-principal))
    (ok true)
  )
)

(define-public (set-max-anchors (new-max uint))
  (begin
    (asserts! (is-some (var-get authority-contract)) (err ERR-PERMISSION-DENIED))
    (asserts! (> new-max u0) (err ERR-INVALID-PROOF-DEPTH))
    (var-set max-anchors new-max)
    (ok true)
  )
)

(define-public (set-anchor-frequency (new-freq uint))
  (begin
    (asserts! (is-some (var-get authority-contract)) (err ERR-PERMISSION-DENIED))
    (asserts! (> new-freq u0) (err ERR-INVALID-ANCHOR-TIMESTAMP))
    (var-set anchor-frequency new-freq)
    (ok true)
  )
)

(define-public (create-sidechain (id uint))
  (let (
    (owner tx-sender)
    (exists (map-get? sidechains owner))
  )
    (asserts! (is-none exists) (err ERR-SIDECHAIN-ALREADY-EXISTS))
    (try! (validate-sidechain-id id))
    (asserts! (is-some (var-get authority-contract)) (err ERR-PERMISSION-DENIED))
    (map-set sidechains owner
      {
        id: id,
        owner: owner,
        latest-root: 0x00,
        anchor-count: u0,
        created-at: block-height
      }
    )
    (ok id)
  )
)

(define-public (anchor-state
  (sidechain-id uint)
  (merkle-root (buff 32))
  (state-hash (buff 32))
  (timestamp uint)
  (proof (list 32 (buff 32)))
  (leaf (buff 32))
  (proof-depth uint)
)
  (let (
    (owner tx-sender)
    (sidechain (unwrap! (map-get? sidechains owner) (err ERR-SIDECHAIN-NOT-FOUND)))
    (next-id (var-get next-anchor-id))
    (current-max (var-get max-anchors))
    (sc-id (get id sidechain))
    (count (get anchor-count sidechain))
    (freq (var-get anchor-frequency))
  )
    (asserts! (is-eq sidechain-id sc-id) (err ERR-INVALID-SIDECHAIN-ID))
    (asserts! (< next-id current-max) (err ERR-MAX-ANCHORS-EXCEEDED))
    (try! (validate-state-hash state-hash))
    (try! (validate-anchor-timestamp timestamp))
    (try! (validate-proof-depth proof-depth))
    (try! (validate-merkle-proof leaf proof merkle-root))
    (try! (prevent-replay sc-id timestamp))
    (asserts! (is-eq (mod count freq) u0) (err ERR-ANCHOR-FREQUENCY))
    (asserts! (not (is-anchor-finalized next-id)) (err ERR-ANCHOR-ALREADY-EXISTS))
    (map-set anchors next-id
      {
        sidechain-id: sc-id,
        merkle-root: merkle-root,
        state-hash: state-hash,
        timestamp: timestamp,
        anchorer: owner,
        proof-depth: proof-depth,
        is-finalized: false
      }
    )
    (map-set sidechains owner
      {
        id: sc-id,
        owner: owner,
        latest-root: merkle-root,
        anchor-count: (+ count u1),
        created-at: (get created-at sidechain)
      }
    )
    (var-set current-merkle-root merkle-root)
    (var-set next-anchor-id (+ next-id u1))
    (print { event: "state-anchored", id: next-id })
    (ok next-id)
  )
)

(define-public (finalize-anchor (anchor-id uint))
  (let (
    (anchor (unwrap! (map-get? anchors anchor-id) (err ERR-ANCHOR-ALREADY-EXISTS)))
    (sc-id (get sidechain-id anchor))
    (sidechain (unwrap! (map-get? sidechains (get anchorer anchor)) (err ERR-SIDECHAIN-NOT-FOUND)))
  )
    (asserts! (is-eq tx-sender (get owner sidechain)) (err ERR-NOT-AUTHORIZED))
    (asserts! (not (get is-finalized anchor)) (err ERR-ANCHOR-ALREADY-EXISTS))
    (map-set anchors anchor-id
      (merge anchor { is-finalized: true })
    )
    (print { event: "anchor-finalized", id: anchor-id })
    (ok true)
  )
)

(define-public (verify-proof (anchor-id uint) (leaf (buff 32)) (proof (list 32 (buff 32))))
  (let (
    (anchor (unwrap! (map-get? anchors anchor-id) (err ERR-ANCHOR-ALREADY-EXISTS)))
    (root (get merkle-root anchor))
  )
    (asserts! (get is-finalized anchor) (err ERR-NOT-AUTHORIZED))
    (try! (validate-merkle-proof leaf proof root))
    (ok true)
  )
)

(define-public (get-total-anchors)
  (ok (var-get next-anchor-id))
)