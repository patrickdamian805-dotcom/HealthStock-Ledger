import { describe, it, expect, beforeEach } from "vitest";
import { stringAsciiCV, uintCV, intCV, principalCV, listCV } from "@stacks/transactions";

const ERR_NOT_AUTHORIZED = 100;
const ERR_INVALID_SKU = 101;
const ERR_INVALID_QUANTITY = 102;
const ERR_INVALID_LOCATION = 103;
const ERR_INVALID_ITEM_TYPE = 104;
const ERR_INVALID_EXPIRY = 105;
const ERR_BATCH_ALREADY_EXISTS = 106;
const ERR_BATCH_NOT_FOUND = 107;
const ERR_INVALID_HASH = 108;
const ERR_MAX_BATCHES_EXCEEDED = 109;
const ERR_INVALID_UPDATE = 110;
const ERR_PERMISSION_DENIED = 111;
const ERR_NEGATIVE_QUANTITY = 112;

interface InventoryItem {
  quantity: bigint;
  location: string;
  itemType: string;
  expiry: bigint;
  timestamp: bigint;
  updatedBy: string;
}

interface Batch {
  sku: string;
  quantity: bigint;
  batchHash: string;
  mintedToken: bigint;
  status: boolean;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class InventoryManagerMock {
  state: {
    nextBatchId: bigint;
    maxBatches: bigint;
    anchorFee: bigint;
    permissionContract: string | null;
    inventory: Map<string, InventoryItem>;
    batches: Map<bigint, Batch>;
    skusByLocation: Map<string, string[]>;
    batchSkus: Map<string, bigint[]>;
  } = {
    nextBatchId: 0n,
    maxBatches: 5000n,
    anchorFee: 500n,
    permissionContract: null,
    inventory: new Map(),
    batches: new Map(),
    skusByLocation: new Map(),
    batchSkus: new Map(),
  };
  blockHeight: bigint = 0n;
  caller: string = "ST1TEST";
  permissions: Map<string, Set<string>> = new Map([["write-inventory", new Set(["ST1TEST"])], ["anchor-batch", new Set(["ST1TEST"])]]);
  stxTransfers: Array<{ amount: bigint; from: string; to: string | null }> = [];
  sip005Minted: Set<bigint> = new Set();

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      nextBatchId: 0n,
      maxBatches: 5000n,
      anchorFee: 500n,
      permissionContract: null,
      inventory: new Map(),
      batches: new Map(),
      skusByLocation: new Map(),
      batchSkus: new Map(),
    };
    this.blockHeight = 0n;
    this.caller = "ST1TEST";
    this.permissions = new Map([["write-inventory", new Set(["ST1TEST"])], ["anchor-batch", new Set(["ST1TEST"])]]);
    this.stxTransfers = [];
    this.sip005Minted.clear();
  }

  checkAccess(caller: string, scope: string): Result<boolean> {
    const allowed = this.permissions.get(scope)?.has(caller) || false;
    return { ok: true, value: allowed };
  }

  setPermissionContract(contractPrincipal: string): Result<boolean> {
    if (this.state.permissionContract !== null) return { ok: false, value: false };
    this.state.permissionContract = contractPrincipal;
    return { ok: true, value: true };
  }

  setMaxBatches(newMax: bigint): Result<boolean> {
    if (!this.state.permissionContract) return { ok: false, value: false };
    if (newMax <= 0n) return { ok: false, value: false };
    this.state.maxBatches = newMax;
    return { ok: true, value: true };
  }

  setAnchorFee(newFee: bigint): Result<boolean> {
    if (!this.state.permissionContract) return { ok: false, value: false };
    if (newFee < 0n) return { ok: false, value: false };
    this.state.anchorFee = newFee;
    return { ok: true, value: true };
  }

  updateStock(sku: string, delta: bigint): Result<bigint> {
    if (sku.length === 0 || sku.length > 32) return { ok: false, value: BigInt(ERR_INVALID_SKU) };
    if (!this.checkAccess(this.caller, "write-inventory").value) return { ok: false, value: BigInt(ERR_PERMISSION_DENIED) };
    const current = this.state.inventory.get(sku);
    if (current) {
      let newQty = current.quantity;
      if (delta >= 0n) {
        newQty += delta;
      } else {
        const absDelta = delta * -1n;
        if (absDelta > newQty) return { ok: false, value: BigInt(ERR_NEGATIVE_QUANTITY) };
        newQty -= absDelta;
      }
      this.state.inventory.set(sku, {
        ...current,
        quantity: newQty,
        timestamp: this.blockHeight,
        updatedBy: this.caller,
      });
      return { ok: true, value: newQty };
    } else {
      if (delta >= 0n) {
        this.state.inventory.set(sku, {
          quantity: delta,
          location: "",
          itemType: "",
          expiry: 0n,
          timestamp: this.blockHeight,
          updatedBy: this.caller,
        });
        return { ok: true, value: delta };
      } else {
        return { ok: false, value: BigInt(ERR_NEGATIVE_QUANTITY) };
      }
    }
  }

  initInventoryItem(sku: string, qty: bigint, loc: string, typ: string, exp: bigint): Result<boolean> {
    if (sku.length === 0 || sku.length > 32) return { ok: false, value: false };
    if (qty <= 0n) return { ok: false, value: false };
    if (loc.length === 0 || loc.length > 64) return { ok: false, value: false };
    if (!["vaccine", "ppe", "pharma"].includes(typ)) return { ok: false, value: false };
    if (exp <= this.blockHeight) return { ok: false, value: false };
    if (!this.checkAccess(this.caller, "write-inventory").value) return { ok: false, value: false };
    if (this.state.inventory.has(sku)) return { ok: false, value: false };
    if (!this.state.skusByLocation.has(loc)) this.state.skusByLocation.set(loc, []);
    const existingSkus = this.state.skusByLocation.get(loc)!;
    if (existingSkus.length >= 200) return { ok: false, value: false };
    existingSkus.push(sku);
    this.state.skusByLocation.set(loc, existingSkus);
    this.state.inventory.set(sku, {
      quantity: qty,
      location: loc,
      itemType: typ,
      expiry: exp,
      timestamp: this.blockHeight,
      updatedBy: this.caller,
    });
    return { ok: true, value: true };
  }

  batchCommit(skuList: string[], batchHash: string, totalQty: bigint): Result<bigint> {
    if (batchHash.length !== 64) return { ok: false, value: BigInt(ERR_INVALID_HASH) };
    if (totalQty <= 0n) return { ok: false, value: BigInt(ERR_INVALID_QUANTITY) };
    if (!this.checkAccess(this.caller, "anchor-batch").value) return { ok: false, value: BigInt(ERR_PERMISSION_DENIED) };
    if (this.state.nextBatchId >= this.state.maxBatches) return { ok: false, value: BigInt(ERR_MAX_BATCHES_EXCEEDED) };
    if (skuList.length === 0 || skuList.length > 100) return { ok: false, value: BigInt(ERR_INVALID_UPDATE) };
    if (skuList[0].length > 32) return { ok: false, value: BigInt(ERR_INVALID_SKU) };
    const tokenId = this.state.nextBatchId;
    this.sip005Minted.add(tokenId);
    this.state.batches.set(tokenId, {
      sku: skuList[0],
      quantity: totalQty,
      batchHash,
      mintedToken: tokenId,
      status: true,
    });
    const skusLen = skuList.map(s => BigInt(s.length));
    this.state.batchSkus.set(batchHash, skusLen.slice(0, 100));
    this.state.nextBatchId += 1n;
    return { ok: true, value: tokenId };
  }

  deactivateBatch(id: bigint): Result<boolean> {
    const batch = this.state.batches.get(id);
    if (!batch) return { ok: false, value: false };
    if (!this.checkAccess(this.caller, "anchor-batch").value) return { ok: false, value: false };
    if (!batch.status) return { ok: false, value: false };
    this.state.batches.set(id, { ...batch, status: false });
    return { ok: true, value: true };
  }

  getInventory(sku: string): InventoryItem | null {
    return this.state.inventory.get(sku) || null;
  }

  getBatch(id: bigint): Batch | null {
    return this.state.batches.get(id) || null;
  }

  getSkusByLocation(loc: string): string[] {
    return this.state.skusByLocation.get(loc) || [];
  }

  getBatchSkus(hash: string): bigint[] {
    return this.state.batchSkus.get(hash) || [];
  }

  getBatchCount(): Result<bigint> {
    return { ok: true, value: this.state.nextBatchId };
  }

  getTotalStockByType(typ: string): Result<bigint> {
    let total = 0n;
    for (const item of this.state.inventory.values()) {
      if (item.itemType === typ) total += item.quantity;
    }
    return { ok: true, value: total };
  }
}

describe("InventoryManager", () => {
  let contract: InventoryManagerMock;

  beforeEach(() => {
    contract = new InventoryManagerMock();
    contract.reset();
  });

  it("updates stock successfully for existing SKU", () => {
    contract.setPermissionContract("ST2TEST");
    contract.initInventoryItem("SKU123", 100n, "LOC1", "vaccine", 100n);
    const result = contract.updateStock("SKU123", 50n);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(150n);
    const item = contract.getInventory("SKU123");
    expect(item?.quantity).toBe(150n);
    expect(item?.timestamp).toBe(0n);
    expect(item?.updatedBy).toBe("ST1TEST");
  });

  it("initializes inventory item successfully", () => {
    contract.setPermissionContract("ST2TEST");
    const result = contract.initInventoryItem("SKU456", 200n, "HospitalA", "ppe", 200n);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const item = contract.getInventory("SKU456");
    expect(item?.quantity).toBe(200n);
    expect(item?.location).toBe("HospitalA");
    expect(item?.itemType).toBe("ppe");
    expect(item?.expiry).toBe(200n);
    const skus = contract.getSkusByLocation("HospitalA");
    expect(skus).toContain("SKU456");
  });

  it("commits batch successfully", () => {
    contract.setPermissionContract("ST2TEST");
    const skuList = ["SKU789", "SKU790"];
    const result = contract.batchCommit(skuList, "a".repeat(64), 300n);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(0n);
    expect(contract.sip005Minted.has(0n)).toBe(true);
    const batch = contract.getBatch(0n);
    expect(batch?.quantity).toBe(300n);
    expect(batch?.batchHash).toBe("a".repeat(64));
    expect(batch?.status).toBe(true);
    const batchSkus = contract.getBatchSkus("a".repeat(64));
    expect(batchSkus.length).toBe(2);
  });

  it("deactivates batch successfully", () => {
    contract.setPermissionContract("ST2TEST");
    contract.batchCommit(["SKU999"], "b".repeat(64), 400n);
    const result = contract.deactivateBatch(0n);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const batch = contract.getBatch(0n);
    expect(batch?.status).toBe(false);
  });

  it("rejects update stock without permission", () => {
    contract.permissions.get("write-inventory")?.delete("ST1TEST");
    const result = contract.updateStock("SKU111", 10n);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(BigInt(ERR_PERMISSION_DENIED));
  });

  it("rejects init with invalid item type", () => {
    contract.setPermissionContract("ST2TEST");
    const result = contract.initInventoryItem("SKU222", 50n, "LOC2", "invalid", 50n);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects batch commit with invalid hash length", () => {
    contract.setPermissionContract("ST2TEST");
    const result = contract.batchCommit(["SKU333"], "short", 60n);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(BigInt(ERR_INVALID_HASH));
  });

  it("rejects negative quantity update", () => {
    contract.setPermissionContract("ST2TEST");
    contract.initInventoryItem("SKU444", 10n, "LOC3", "pharma", 10n);
    const result = contract.updateStock("SKU444", -20n);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(BigInt(ERR_NEGATIVE_QUANTITY));
  });

  it("returns total stock by type correctly", () => {
    contract.setPermissionContract("ST2TEST");
    contract.initInventoryItem("VAX1", 100n, "LOC4", "vaccine", 100n);
    contract.initInventoryItem("PPE1", 200n, "LOC4", "ppe", 100n);
    contract.initInventoryItem("VAX2", 150n, "LOC5", "vaccine", 100n);
    const result = contract.getTotalStockByType("vaccine");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(250n);
  });

  it("rejects init with existing SKU", () => {
    contract.setPermissionContract("ST2TEST");
    contract.initInventoryItem("SKU555", 70n, "LOC6", "vaccine", 70n);
    const result = contract.initInventoryItem("SKU555", 80n, "LOC7", "ppe", 80n);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects batch commit with empty SKU list", () => {
    contract.setPermissionContract("ST2TEST");
    const result = contract.batchCommit([], "c".repeat(64), 100n);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(BigInt(ERR_INVALID_UPDATE));
  });

  it("rejects batch commit when max exceeded", () => {
    contract.setPermissionContract("ST2TEST");
    contract.state.maxBatches = 1n;
    contract.batchCommit(["SKU777"], "d".repeat(64), 110n);
    const result = contract.batchCommit(["SKU778"], "e".repeat(64), 120n);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(BigInt(ERR_MAX_BATCHES_EXCEEDED));
  });

  it("returns correct batch count", () => {
    contract.setPermissionContract("ST2TEST");
    contract.batchCommit(["SKU888"], "f".repeat(64), 130n);
    contract.batchCommit(["SKU889"], "g".repeat(64), 140n);
    const result = contract.getBatchCount();
    expect(result.ok).toBe(true);
    expect(result.value).toBe(2n);
  });
});