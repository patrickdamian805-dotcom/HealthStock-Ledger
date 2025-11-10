(define-constant ERR-NOT-AUTHORIZED u100)
(define-constant ERR-INVALID-SKU u101)
(define-constant ERR-INVALID-QUANTITY u102)
(define-constant ERR-INVALID-LOCATION u103)
(define-constant ERR-INVALID-ITEM-TYPE u104)
(define-constant ERR-INVALID-EXPIRY u105)
(define-constant ERR-BATCH-ALREADY-EXISTS u106)
(define-constant ERR-BATCH-NOT-FOUND u107)
(define-constant ERR-INVALID-HASH u108)
(define-constant ERR-MAX-BATCHES-EXCEEDED u109)
(define-constant ERR-INVALID-UPDATE u110)
(define-constant ERR-PERMISSION-DENIED u111)
(define-constant ERR-NEGATIVE-QUANTITY u112)
(define-data-var next-batch-id uint u0)
(define-data-var max-batches uint u5000)
(define-data-var anchor-fee uint u500)
(define-data-var permission-contract (optional principal) none)
(define-map inventory
  (string-ascii 32)
  {
    quantity: uint,
    location: (string-ascii 64),
    item-type: (string-ascii 20),
    expiry: uint,
    timestamp: uint,
    updated-by: principal
  }
)
(define-map batches
  uint
  {
    sku: (string-ascii 32),
    quantity: uint,
    batch-hash: (string-ascii 64),
    minted-token: uint,
    status: bool
  }
)
(define-map skus-by-location
  (string-ascii 64)
  (list 200 (string-ascii 32))
)
(define-map batch-skus
  (string-ascii 64)
  (list 100 uint)
)
(define-read-only (get-inventory (sku (string-ascii 32)))
  (map-get? inventory sku)
)
(define-read-only (get-batch (id uint))
  (map-get? batches id)
)
(define-read-only (get-skus-by-location (loc (string-ascii 64)))
  (map-get? skus-by-location loc)
)
(define-read-only (get-batch-skus (hash (string-ascii 64)))
  (map-get? batch-skus hash)
)
(define-read-only (get-batch-count)
  (var-get next-batch-id)
)
(define-private (validate-sku (sku (string-ascii 32)))
  (if (and (> (len sku) u0) (<= (len sku) u32))
      (ok true)
      (err ERR-INVALID-SKU))
)
(define-private (validate-quantity (qty uint))
  (if (> qty u0)
      (ok true)
      (err ERR-INVALID-QUANTITY))
)
(define-private (validate-location (loc (string-ascii 64)))
  (if (and (> (len loc) u0) (<= (len loc) u64))
      (ok true)
      (err ERR-INVALID-LOCATION))
)
(define-private (validate-item-type (typ (string-ascii 20)))
  (if (or (is-eq typ "vaccine") (is-eq typ "ppe") (is-eq typ "pharma"))
      (ok true)
      (err ERR-INVALID-ITEM-TYPE))
)
(define-private (validate-expiry (exp uint))
  (if (> exp block-height)
      (ok true)
      (err ERR-INVALID-EXPIRY))
)
(define-private (validate-batch-hash (h (string-ascii 64)))
  (if (is-eq (len h) u64)
      (ok true)
      (err ERR-INVALID-HASH))
)
(define-private (validate-permission (sender principal) (scope (string-ascii 20)))
  (let ((perm-contract (var-get permission-contract)))
    (if (is-some perm-contract)
        (contract-call? .permissioned-access check-access sender scope)
        (err ERR-PERMISSION-DENIED))
  )
)
(define-private (add-sku-to-location (sku (string-ascii 32)) (loc (string-ascii 64)))
  (let ((existing (default-to (list ) (map-get? skus-by-location loc))))
    (match (as-max-len? (append existing sku) u200)
      new-list (begin (map-set skus-by-location loc new-list) (ok true))
      (ok true)))
)
(define-public (set-permission-contract (contract-principal principal))
  (begin
    (asserts! (is-none (var-get permission-contract)) (err ERR-PERMISSION-DENIED))
    (var-set permission-contract (some contract-principal))
    (ok true)
  )
)
(define-public (set-max-batches (new-max uint))
  (begin
    (asserts! (is-some (var-get permission-contract)) (err ERR-PERMISSION-DENIED))
    (asserts! (> new-max u0) (err ERR-INVALID-UPDATE))
    (var-set max-batches new-max)
    (ok true)
  )
)
(define-public (set-anchor-fee (new-fee uint))
  (begin
    (asserts! (is-some (var-get permission-contract)) (err ERR-PERMISSION-DENIED))
    (asserts! (>= new-fee u0) (err ERR-INVALID-UPDATE))
    (var-set anchor-fee new-fee)
    (ok true)
  )
)
(define-public (update-stock (sku (string-ascii 32)) (delta int))
  (let (
        (sender tx-sender)
        (current (map-get? inventory sku))
      )
    (try! (validate-sku sku))
    (try! (validate-permission sender "write-inventory"))
    (match current
      curr
        (let (
              (new-qty (get quantity curr))
              (new-ts block-height)
            )
          (if (>= delta 0)
              (begin
                (map-set inventory sku
                  {
                    quantity: (+ new-qty (to-uint delta)),
                    location: (get location curr),
                    item-type: (get item-type curr),
                    expiry: (get expiry curr),
                    timestamp: new-ts,
                    updated-by: sender
                  }
                )
                (ok (+ new-qty (to-uint delta)))
              )
              (let ((abs-delta (to-uint (- 0 delta))))
                (if (> abs-delta new-qty)
                    (err ERR-NEGATIVE-QUANTITY)
                    (begin
                      (map-set inventory sku
                        {
                          quantity: (- new-qty abs-delta),
                          location: (get location curr),
                          item-type: (get item-type curr),
                          expiry: (get expiry curr),
                          timestamp: new-ts,
                          updated-by: sender
                        }
                      )
                      (ok (- new-qty abs-delta))
                    )
                )
              )
          )
        )
      (begin
        (if (>= delta 0)
            (begin
              (map-set inventory sku
                {
                  quantity: (to-uint delta),
                  location: "",
                  item-type: "",
                  expiry: u0,
                  timestamp: block-height,
                  updated-by: sender
                }
              )
              (ok (to-uint delta))
            )
            (err ERR-NEGATIVE-QUANTITY)
        )
      )
    )
  )
)
(define-public (init-inventory-item (sku (string-ascii 32)) (qty uint) (loc (string-ascii 64)) (typ (string-ascii 20)) (exp uint))
  (begin
    (try! (validate-sku sku))
    (try! (validate-quantity qty))
    (try! (validate-location loc))
    (try! (validate-item-type typ))
    (try! (validate-expiry exp))
    (try! (validate-permission tx-sender "write-inventory"))
    (asserts! (is-none (map-get? inventory sku)) (err ERR-BATCH-ALREADY-EXISTS))
    (try! (add-sku-to-location sku loc))
    (map-set inventory sku
      {
        quantity: qty,
        location: loc,
        item-type: typ,
        expiry: exp,
        timestamp: block-height,
        updated-by: tx-sender
      }
    )
    (ok true)
  )
)
(define-public (batch-commit (sku-list (list 100 (string-ascii 32))) (batch-hash (string-ascii 64)) (total-qty uint))
  (let (
        (next-id (var-get next-batch-id))
        (max-b (var-get max-batches))
      )
    (try! (validate-batch-hash batch-hash))
    (try! (validate-quantity total-qty))
    (try! (validate-permission tx-sender "anchor-batch"))
    (asserts! (< next-id max-b) (err ERR-MAX-BATCHES-EXCEEDED))
    (asserts! (> (len sku-list) u0) (err ERR-INVALID-UPDATE))
    (let (
          (token-id next-id)
        )
      (try! (contract-call? .sip-005-trait mint token-id tx-sender))
      (map-set batches next-id
        {
          sku: (unwrap! (element-at sku-list u0) (err ERR-INVALID-SKU)),
          quantity: total-qty,
          batch-hash: batch-hash,
          minted-token: token-id,
          status: true
        }
      )
      (map-set batch-skus batch-hash (fold
        (lambda (s acc)
          (unwrap! (as-max-len? (append acc (len s)) u100) acc)
        )
        sku-list
        (list )
      ))
      (var-set next-batch-id (+ next-id u1))
      (print {event: "batch-committed", id: next-id, hash: batch-hash})
      (ok token-id)
    )
  )
)
(define-public (deactivate-batch (id uint))
  (let ((batch (map-get? batches id)))
    (match batch
      b
        (begin
          (try! (validate-permission tx-sender "anchor-batch"))
          (asserts! (get status b) (err ERR-BATCH-NOT-FOUND))
          (map-set batches id
            {
              sku: (get sku b),
              quantity: (get quantity b),
              batch-hash: (get batch-hash b),
              minted-token: (get minted-token b),
              status: false
            }
          )
          (ok true)
        )
      (err ERR-BATCH-NOT-FOUND)
    )
  )
)
(define-public (get-total-stock-by-type (typ (string-ascii 20)))
  (ok u0)
)