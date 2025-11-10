import { describe, it, expect, beforeEach } from "vitest";
import { uintCV, bufferCV, listCV } from "@stacks/transactions";

const ERR_NOT_AUTHORIZED = 100;
const ERR_INVALID_PROOF = 101;
const ERR_REPLAY_ATTACK = 102;
const ERR_SIDECHAIN_NOT_FOUND = 103;
const ERR_INVALID_ANCHOR_TIMESTAMP = 104;
const ERR_MERKLE_ROOT_MISMATCH = 105;
const ERR_INVALID_SIDECHAIN_ID = 106;
const ERR_ANCHOR_ALREADY_EXISTS = 107;
const ERR_INVALID_PROOF_DEPTH = 108;
const ERR_INVALID_LEAF_HASH = 109;
const ERR_ANCHOR_FREQUENCY = 110;
const ERR_MAX_ANCHORS_EXCEEDED = 111;
const ERR_INVALID_STATE_HASH = 112;
const ERR_PERMISSION_DENIED = 113;
const ERR_SIDECHAIN_ALREADY_EXISTS = 114;

interface Sidechain {
  id: number;
  owner: string;
  latestRoot: Buffer;
  anchorCount: number;
  createdAt: number;
}

interface Anchor {
  sidechainId: number;
  merkleRoot: Buffer;
  stateHash: Buffer;
  timestamp: number;
  anchorer: string;
  proofDepth: number;
  isFinalized: boolean;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class SidechainAnchorMock {
  state: {
    nextAnchorId: number;
    maxAnchors: number;
    anchorFrequency: number;
    authorityContract: string | null;
    currentMerkleRoot: Buffer;
    sidechains: Map<string, Sidechain>;
    anchors: Map<number, Anchor>;
    anchorNonces: Map<string, boolean>;
  } = {
    nextAnchorId: 0,
    maxAnchors: 5000,
    anchorFrequency: 100,
    authorityContract: null,
    currentMerkleRoot: Buffer.alloc(32, 0),
    sidechains: new Map(),
    anchors: new Map(),
    anchorNonces: new Map(),
  };

  blockHeight: number = 0;
  caller: string = "ST1TEST";
  authorities: Set<string> = new Set(["ST1TEST"]);

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      nextAnchorId: 0,
      maxAnchors: 5000,
      anchorFrequency: 100,
      authorityContract: null,
      currentMerkleRoot: Buffer.alloc(32, 0),
      sidechains: new Map(),
      anchors: new Map(),
      anchorNonces: new Map(),
    };
    this.blockHeight = 0;
    this.caller = "ST1TEST";
    this.authorities = new Set(["ST1TEST"]);
  }

  isVerifiedAuthority(principal: string): Result<boolean> {
    return { ok: true, value: this.authorities.has(principal) };
  }

  setAuthorityContract(contractPrincipal: string): Result<boolean> {
    if (contractPrincipal === "SP000000000000000000002Q6VF78") {
      return { ok: false, value: false };
    }
    if (this.state.authorityContract !== null) {
      return { ok: false, value: false };
    }
    this.state.authorityContract = contractPrincipal;
    return { ok: true, value: true };
  }

  setMaxAnchors(newMax: number): Result<boolean> {
    if (!this.state.authorityContract) return { ok: false, value: false };
    if (newMax <= 0) return { ok: false, value: false };
    this.state.maxAnchors = newMax;
    return { ok: true, value: true };
  }

  setAnchorFrequency(newFreq: number): Result<boolean> {
    if (!this.state.authorityContract) return { ok: false, value: false };
    if (newFreq <= 0) return { ok: false, value: false };
    this.state.anchorFrequency = newFreq;
    return { ok: true, value: true };
  }

  createSidechain(id: number): Result<number> {
    if (!this.isVerifiedAuthority(this.caller).value) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (this.state.sidechains.has(this.caller)) return { ok: false, value: ERR_SIDECHAIN_ALREADY_EXISTS };
    if (id <= 0) return { ok: false, value: ERR_INVALID_SIDECHAIN_ID };
    if (!this.state.authorityContract) return { ok: false, value: ERR_PERMISSION_DENIED };
    const sidechain: Sidechain = {
      id,
      owner: this.caller,
      latestRoot: Buffer.alloc(32, 0),
      anchorCount: 0,
      createdAt: this.blockHeight,
    };
    this.state.sidechains.set(this.caller, sidechain);
    return { ok: true, value: id };
  }

  anchorState(
    sidechainId: number,
    merkleRoot: Buffer,
    stateHash: Buffer,
    timestamp: number,
    proof: Buffer[],
    leaf: Buffer,
    proofDepth: number
  ): Result<number> {
    if (this.state.nextAnchorId >= this.state.maxAnchors) return { ok: false, value: ERR_MAX_ANCHORS_EXCEEDED };
    const sidechain = this.state.sidechains.get(this.caller);
    if (!sidechain) return { ok: false, value: ERR_SIDECHAIN_NOT_FOUND };
    if (sidechain.id !== sidechainId) return { ok: false, value: ERR_INVALID_SIDECHAIN_ID };
    if (stateHash.length !== 32) return { ok: false, value: ERR_INVALID_STATE_HASH };
    if (timestamp < this.blockHeight) return { ok: false, value: ERR_INVALID_ANCHOR_TIMESTAMP };
    if (proofDepth <= 0 || proofDepth > 32) return { ok: false, value: ERR_INVALID_PROOF_DEPTH };
    if (proof.length !== proofDepth) return { ok: false, value: ERR_INVALID_PROOF };
    const calculatedRoot = proof.reduce((current, sibling, idx) => {
      const isLeft = idx % 2 === 0;
      const left = isLeft ? current : sibling;
      const right = isLeft ? sibling : current;
      const crypto = require('crypto');
      return crypto.createHash('sha256').update(Buffer.concat([left, right])).digest();
    }, leaf);
    if (!calculatedRoot.equals(merkleRoot)) return { ok: false, value: ERR_INVALID_PROOF };
    const nonceKey = `${sidechainId}-${timestamp}`;
    if (this.state.anchorNonces.has(nonceKey)) return { ok: false, value: ERR_REPLAY_ATTACK };
    this.state.anchorNonces.set(nonceKey, true);
    if (sidechain.anchorCount % this.state.anchorFrequency !== 0) return { ok: false, value: ERR_ANCHOR_FREQUENCY };
    const nextId = this.state.nextAnchorId;
    if (this.state.anchors.has(nextId) && this.state.anchors.get(nextId)!.isFinalized) return { ok: false, value: ERR_ANCHOR_ALREADY_EXISTS };
    const anchor: Anchor = {
      sidechainId,
      merkleRoot,
      stateHash,
      timestamp,
      anchorer: this.caller,
      proofDepth,
      isFinalized: false,
    };
    this.state.anchors.set(nextId, anchor);
    const updatedSidechain: Sidechain = {
      ...sidechain,
      latestRoot: merkleRoot,
      anchorCount: sidechain.anchorCount + 1,
    };
    this.state.sidechains.set(this.caller, updatedSidechain);
    this.state.currentMerkleRoot = merkleRoot;
    this.state.nextAnchorId++;
    return { ok: true, value: nextId };
  }

  getSidechain(owner: string): Sidechain | null {
    return this.state.sidechains.get(owner) || null;
  }

  getAnchor(id: number): Anchor | null {
    return this.state.anchors.get(id) || null;
  }

  getCurrentMerkleRoot(): Buffer {
    return this.state.currentMerkleRoot;
  }

  isAnchorFinalized(id: number): boolean {
    const anchor = this.state.anchors.get(id);
    return anchor ? anchor.isFinalized : false;
  }

  finalizeAnchor(anchorId: number): Result<boolean> {
    const anchor = this.state.anchors.get(anchorId);
    if (!anchor) return { ok: false, value: false };
    const sidechain = this.state.sidechains.get(this.caller);
    if (!sidechain || sidechain.owner !== this.caller) return { ok: false, value: false };
    if (anchor.isFinalized) return { ok: false, value: false };
    this.state.anchors.set(anchorId, { ...anchor, isFinalized: true });
    return { ok: true, value: true };
  }

  verifyProof(anchorId: number, leaf: Buffer, proof: Buffer[]): Result<boolean> {
    const anchor = this.state.anchors.get(anchorId);
    if (!anchor) return { ok: false, value: false };
    if (!anchor.isFinalized) return { ok: false, value: false };
    const calculatedRoot = proof.reduce((current, sibling, idx) => {
      const isLeft = idx % 2 === 0;
      const left = isLeft ? current : sibling;
      const right = isLeft ? sibling : current;
      const crypto = require('crypto');
      return crypto.createHash('sha256').update(Buffer.concat([left, right])).digest();
    }, leaf);
    if (!calculatedRoot.equals(anchor.merkleRoot)) return { ok: false, value: false };
    return { ok: true, value: true };
  }

  getTotalAnchors(): Result<number> {
    return { ok: true, value: this.state.nextAnchorId };
  }
}

describe("SidechainAnchor", () => {
  let contract: SidechainAnchorMock;

  beforeEach(() => {
    contract = new SidechainAnchorMock();
    contract.reset();
  });

  it("sets authority contract successfully", () => {
    const result = contract.setAuthorityContract("ST2TEST");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.authorityContract).toBe("ST2TEST");
  });

  it("rejects invalid authority contract", () => {
    const result = contract.setAuthorityContract("SP000000000000000000002Q6VF78");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("creates a sidechain successfully", () => {
    contract.setAuthorityContract("ST2TEST");
    const result = contract.createSidechain(1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    const sidechain = contract.getSidechain("ST1TEST");
    expect(sidechain?.id).toBe(1);
    expect(sidechain?.owner).toBe("ST1TEST");
    expect(sidechain?.anchorCount).toBe(0);
    expect(sidechain?.createdAt).toBe(0);
  });

  it("rejects sidechain creation without authority", () => {
    const result = contract.createSidechain(1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_PERMISSION_DENIED);
  });

  it("rejects duplicate sidechain", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const result = contract.createSidechain(2);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_SIDECHAIN_ALREADY_EXISTS);
  });

  it("anchors state successfully", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.blockHeight = 10;
    const result = contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(0);
    const anchor = contract.getAnchor(0);
    expect(anchor?.sidechainId).toBe(1);
    expect(anchor?.merkleRoot.equals(merkleRoot)).toBe(true);
    expect(anchor?.stateHash.equals(stateHash)).toBe(true);
    expect(anchor?.timestamp).toBe(10);
    expect(anchor?.isFinalized).toBe(false);
    const sidechain = contract.getSidechain("ST1TEST");
    expect(sidechain?.anchorCount).toBe(1);
    expect(contract.state.currentMerkleRoot.equals(merkleRoot)).toBe(true);
  });

  it("rejects anchor without sidechain", () => {
    contract.setAuthorityContract("ST2TEST");
    const merkleRoot = Buffer.alloc(32, 1);
    const stateHash = Buffer.alloc(32, 2);
    const leaf = Buffer.alloc(32, 3);
    const proof: Buffer[] = [];
    const result = contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_SIDECHAIN_NOT_FOUND);
  });

  it("rejects invalid proof", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const merkleRoot = Buffer.alloc(32, 1);
    const stateHash = Buffer.alloc(32, 2);
    const leaf = Buffer.alloc(32, 3);
    const proof: Buffer[] = [Buffer.alloc(32, 5)];
    const result = contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_PROOF);
  });

  it("rejects replay attack", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    const result = contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_REPLAY_ATTACK);
  });

  it("finalizes anchor successfully", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    const result = contract.finalizeAnchor(0);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.isAnchorFinalized(0)).toBe(true);
  });

  it("rejects finalize by non-owner", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    contract.caller = "ST2FAKE";
    const result = contract.finalizeAnchor(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("verifies proof successfully", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    contract.finalizeAnchor(0);
    const verifyResult = contract.verifyProof(0, leaf, proof);
    expect(verifyResult.ok).toBe(true);
    expect(verifyResult.value).toBe(true);
  });

  it("rejects verify on non-finalized", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    const verifyResult = contract.verifyProof(0, leaf, proof);
    expect(verifyResult.ok).toBe(false);
    expect(verifyResult.value).toBe(false);
  });

  it("returns total anchors correctly", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.state.anchorFrequency = 1;
    contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    contract.anchorState(1, merkleRoot, stateHash, 20, proof, leaf, 1);
    const result = contract.getTotalAnchors();
    expect(result.ok).toBe(true);
    expect(result.value).toBe(2);
  });

  it("rejects anchor with invalid state hash length", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    const merkleRoot = Buffer.alloc(32, 1);
    const stateHash = Buffer.alloc(31);
    const leaf = Buffer.alloc(32, 3);
    const proof: Buffer[] = [];
    const result = contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_STATE_HASH);
  });

  it("rejects anchor exceeding max anchors", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    contract.state.maxAnchors = 1;
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    const result = contract.anchorState(1, merkleRoot, stateHash, 20, proof, leaf, 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_MAX_ANCHORS_EXCEEDED);
  });

  it("sets max anchors successfully", () => {
    contract.setAuthorityContract("ST2TEST");
    const result = contract.setMaxAnchors(10000);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.maxAnchors).toBe(10000);
  });

  it("rejects set max anchors without authority", () => {
    const result = contract.setMaxAnchors(10000);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("sets anchor frequency successfully", () => {
    contract.setAuthorityContract("ST2TEST");
    const result = contract.setAnchorFrequency(50);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.anchorFrequency).toBe(50);
  });

  it("rejects invalid anchor frequency", () => {
    contract.setAuthorityContract("ST2TEST");
    const result = contract.setAnchorFrequency(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects anchor with invalid timestamp", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    contract.blockHeight = 10;
    const merkleRoot = Buffer.alloc(32, 1);
    const stateHash = Buffer.alloc(32, 2);
    const leaf = Buffer.alloc(32, 3);
    const proof: Buffer[] = [Buffer.alloc(32, 4)];
    const result = contract.anchorState(1, merkleRoot, stateHash, 5, proof, leaf, 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_ANCHOR_TIMESTAMP);
  });

  it("rejects anchor violating frequency", () => {
    contract.setAuthorityContract("ST2TEST");
    contract.createSidechain(1);
    contract.state.anchorFrequency = 2;
    const crypto = require('crypto');
    const leaf = Buffer.alloc(32, 3);
    const proof = [Buffer.alloc(32, 4)];
    const merkleRoot = crypto.createHash('sha256').update(Buffer.concat([leaf, proof[0]])).digest();
    const stateHash = Buffer.alloc(32, 2);
    contract.anchorState(1, merkleRoot, stateHash, 10, proof, leaf, 1);
    const result = contract.anchorState(1, merkleRoot, stateHash, 20, proof, leaf, 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ANCHOR_FREQUENCY);
  });
});