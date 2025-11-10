// permissioned-access_test.ts

import { describe, it, expect, beforeEach } from "vitest";
import { stringAsciiCV, uintCV, principalCV } from "@stacks/transactions";

const ERR_NOT_REGISTERED = 100;
const ERR_NOT_AUTHORIZED = 101;
const ERR_INVALID_ROLE = 102;
const ERR_INVALID_SCOPE = 103;
const ERR_PERMISSION_ALREADY_GRANTED = 104;
const ERR_PERMISSION_NOT_FOUND = 105;
const ERR_MAX_SCOPES_EXCEEDED = 107;
const ERR_ORG_NOT_VERIFIED = 108;
const ERR_ROLE_MISMATCH = 109;
const ERR_INVALID_EXPIRY = 111;
const ERR_AUTHORITY_NOT_SET = 112;
const ERR_VOTE_ALREADY_CAST = 115;
const ERR_VOTE_NOT_FOUND = 116;
const ERR_MAX_VOTES_EXCEEDED = 117;

interface OrgRole {
  role: string;
  verified: boolean;
  orgId: number;
}

interface UserPermissions {
  scopes: Array<{ scopeName: string; expiry: number }>;
  expiry: number;
}

interface PermissionVote {
  voters: Array<string>;
  approved: boolean;
  targetScope: string;
  targetUser: string;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class PermissionedAccessMock {
  state: {
    authority: string | null;
    maxScopesPerUser: number;
    multisigThreshold: number;
    orgRoles: Map<string, OrgRole>;
    userPermissions: Map<string, UserPermissions>;
    permissionVotes: Map<number, PermissionVote>;
    nextVoteId: number;
  } = {
    authority: null,
    maxScopesPerUser: 20,
    multisigThreshold: 2,
    orgRoles: new Map(),
    userPermissions: new Map(),
    permissionVotes: new Map(),
    nextVoteId: 0,
  };
  blockHeight: number = 1000;
  caller: string = "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZQM.health-org-registry";

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      authority: null,
      maxScopesPerUser: 20,
      multisigThreshold: 2,
      orgRoles: new Map(),
      userPermissions: new Map(),
      permissionVotes: new Map(),
      nextVoteId: 0,
    };
    this.blockHeight = 1000;
    this.caller = "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZQM.health-org-registry";
  }

  setAuthority(newAuth: string): Result<boolean> {
    if (this.caller !== "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZQM.health-org-registry") {
      return { ok: false, value: false };
    }
    this.state.authority = newAuth;
    return { ok: true, value: true };
  }

  setMaxScopes(newMax: number): Result<boolean> {
    if (!this.state.authority || this.caller !== this.state.authority) return { ok: false, value: false };
    if (newMax <= 0) return { ok: false, value: false };
    this.state.maxScopesPerUser = newMax;
    return { ok: true, value: true };
  }

  setMultisigThreshold(threshold: number): Result<boolean> {
    if (!this.state.authority || this.caller !== this.state.authority) return { ok: false, value: false };
    if (threshold <= 0 || threshold > 10) return { ok: false, value: false };
    this.state.multisigThreshold = threshold;
    return { ok: true, value: true };
  }

  registerOrgRole(org: string, role: string, orgId: number): Result<boolean> {
    if (!["admin", "supplier", "hospital", "verifier"].includes(role)) {
      return { ok: false, value: ERR_INVALID_ROLE };
    }
    const existing = this.state.orgRoles.get(org);
    if (!existing || !existing.verified) {
      return { ok: false, value: ERR_ORG_NOT_VERIFIED };
    }
    this.state.orgRoles.set(org, { role, verified: true, orgId });
    return { ok: true, value: true };
  }

  grantPermissionSingle(grantee: string, scope: string, expiry: number): Result<boolean> {
    if (!this.state.authority || this.caller !== this.state.authority) {
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    }
    if (!["read-inventory", "write-stock", "query-global", "audit-logs", "admin-access"].includes(scope)) {
      return { ok: false, value: ERR_INVALID_SCOPE };
    }
    if (expiry <= this.blockHeight) {
      return { ok: false, value: ERR_INVALID_EXPIRY };
    }
    const currentPerms = this.state.userPermissions.get(grantee);
    const newScopeTuple = { scopeName: scope, expiry };
    if (currentPerms) {
      if (currentPerms.scopes.some(s => s.scopeName === scope)) {
        return { ok: false, value: ERR_PERMISSION_ALREADY_GRANTED };
      }
      const newScopes = [...currentPerms.scopes, newScopeTuple];
      if (newScopes.length > this.state.maxScopesPerUser) {
        return { ok: false, value: ERR_MAX_SCOPES_EXCEEDED };
      }
      this.state.userPermissions.set(grantee, { scopes: newScopes, expiry });
    } else {
      this.state.userPermissions.set(grantee, { scopes: [newScopeTuple], expiry });
    }
    return { ok: true, value: true };
  }

  requestPermissionMultisig(targetUser: string, scope: string, expiry: number): Result<number> {
    if (!["read-inventory", "write-stock", "query-global", "audit-logs", "admin-access"].includes(scope)) {
      return { ok: false, value: ERR_INVALID_SCOPE };
    }
    if (expiry <= this.blockHeight) {
      return { ok: false, value: ERR_INVALID_EXPIRY };
    }
    if (this.state.userPermissions.get(targetUser)?.scopes.some(s => s.scopeName === scope)) {
      return { ok: false, value: ERR_PERMISSION_ALREADY_GRANTED };
    }
    const newVoteId = this.state.nextVoteId;
    this.state.permissionVotes.set(newVoteId, {
      voters: [],
      approved: false,
      targetScope: scope,
      targetUser,
    });
    this.state.nextVoteId++;
    return { ok: true, value: newVoteId };
  }

  voteOnPermission(voteId: number, approve: boolean): Result<boolean> {
    const vote = this.state.permissionVotes.get(voteId);
    if (!vote) {
      return { ok: false, value: ERR_VOTE_NOT_FOUND };
    }
    const voterRole = this.state.orgRoles.get(this.caller)?.role;
    if (voterRole !== "verifier") {
      return { ok: false, value: ERR_ROLE_MISMATCH };
    }
    if (vote.voters.includes(this.caller)) {
      return { ok: false, value: ERR_VOTE_ALREADY_CAST };
    }
    const newVoters = vote.voters.length >= 10 ? vote.voters : [...vote.voters, this.caller];
    if (newVoters.length > 10) {
      return { ok: false, value: ERR_MAX_VOTES_EXCEEDED };
    }
    this.state.permissionVotes.set(voteId, { ...vote, voters: newVoters, approved: approve });
    if (newVoters.length >= this.state.multisigThreshold) {
      this.grantPermissionSingle(vote.targetUser, vote.targetScope, this.blockHeight + 5000);
    }
    return { ok: true, value: true };
  }

  checkAccess(user: string, requiredScope: string): Result<boolean> {
    const perms = this.state.userPermissions.get(user);
    if (!perms) return { ok: false, value: ERR_NOT_AUTHORIZED };
    const hasScope = perms.scopes.some(s => s.scopeName === requiredScope);
    return { ok: true, value: hasScope };
  }

  revokeScope(target: string, scope: string): Result<boolean> {
    if (!this.state.authority || this.caller !== this.state.authority) {
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    }
    const perms = this.state.userPermissions.get(target);
    if (!perms) return { ok: false, value: ERR_PERMISSION_NOT_FOUND };
    const filtered = perms.scopes.filter(s => s.scopeName !== scope);
    if (filtered.length === perms.scopes.length) {
      return { ok: false, value: ERR_PERMISSION_NOT_FOUND };
    }
    this.state.userPermissions.set(target, { ...perms, scopes: filtered });
    return { ok: true, value: true };
  }

  revokeAllPermissions(target: string): Result<boolean> {
    if (!this.state.authority || this.caller !== this.state.authority) {
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    }
    this.state.userPermissions.delete(target);
    return { ok: true, value: true };
  }

  isExpired(user: string): Result<boolean> {
    const perms = this.state.userPermissions.get(user);
    if (!perms) return { ok: true, value: true };
    return { ok: true, value: perms.expiry <= this.blockHeight };
  }

  getOrgRole(org: string): OrgRole | null {
    return this.state.orgRoles.get(org) || null;
  }

  getUserPermissions(user: string): UserPermissions | null {
    return this.state.userPermissions.get(user) || null;
  }

  getVoteStatus(voteId: number): PermissionVote | null {
    return this.state.permissionVotes.get(voteId) || null;
  }
}

describe("PermissionedAccess", () => {
  let contract: PermissionedAccessMock;

  beforeEach(() => {
    contract = new PermissionedAccessMock();
    contract.reset();
  });

  it("sets authority successfully", () => {
    const result = contract.setAuthority("ST2AUTHORITY");
    expect(result.ok).toBe(true);
    expect(contract.state.authority).toBe("ST2AUTHORITY");
  });

  it("rejects setting authority from non-registry", () => {
    contract.caller = "ST3FAKE";
    const result = contract.setAuthority("ST2AUTHORITY");
    expect(result.ok).toBe(false);
  });

  it("sets max scopes successfully", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    const result = contract.setMaxScopes(15);
    expect(result.ok).toBe(true);
    expect(contract.state.maxScopesPerUser).toBe(15);
  });

  it("rejects setting max scopes without authority", () => {
    const result = contract.setMaxScopes(15);
    expect(result.ok).toBe(false);
  });

  it("sets multisig threshold successfully", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    const result = contract.setMultisigThreshold(3);
    expect(result.ok).toBe(true);
    expect(contract.state.multisigThreshold).toBe(3);
  });

  it("rejects invalid multisig threshold", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    const result = contract.setMultisigThreshold(11);
    expect(result.ok).toBe(false);
  });

  it("registers org role successfully", () => {
    contract.state.orgRoles.set("ST1ORG", { role: "supplier", verified: true, orgId: 1 });
    const result = contract.registerOrgRole("ST1ORG", "supplier", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const role = contract.getOrgRole("ST1ORG");
    expect(role?.role).toBe("supplier");
    expect(role?.verified).toBe(true);
  });

  it("rejects invalid role for org registration", () => {
    contract.state.orgRoles.set("ST1ORG", { role: "supplier", verified: true, orgId: 1 });
    const result = contract.registerOrgRole("ST1ORG", "invalid", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_ROLE);
  });

  it("rejects unverified org registration", () => {
    contract.state.orgRoles.set("ST1ORG", { role: "supplier", verified: false, orgId: 1 });
    const result = contract.registerOrgRole("ST1ORG", "supplier", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ORG_NOT_VERIFIED);
  });

  it("grants single permission successfully", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    const result = contract.grantPermissionSingle("ST1USER", "read-inventory", contract.blockHeight + 100);
    expect(result.ok).toBe(true);
    const perms = contract.getUserPermissions("ST1USER");
    expect(perms?.scopes[0].scopeName).toBe("read-inventory");
  });

  it("rejects invalid scope for grant", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    const result = contract.grantPermissionSingle("ST1USER", "invalid-scope", contract.blockHeight + 100);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_SCOPE);
  });

  it("rejects expired expiry for grant", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    const result = contract.grantPermissionSingle("ST1USER", "read-inventory", contract.blockHeight - 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_EXPIRY);
  });

  it("rejects grant without authority", () => {
    const result = contract.grantPermissionSingle("ST1USER", "read-inventory", contract.blockHeight + 100);
    expect(result.ok).toBe(false);
  });

  it("requests multisig permission successfully", () => {
    const result = contract.requestPermissionMultisig("ST1USER", "write-stock", contract.blockHeight + 100);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(0);
  });

  it("rejects multisig request for already granted scope", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    contract.grantPermissionSingle("ST1USER", "write-stock", contract.blockHeight + 100);
    const result = contract.requestPermissionMultisig("ST1USER", "write-stock", contract.blockHeight + 100);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_PERMISSION_ALREADY_GRANTED);
  });

  it("rejects vote from non-verifier", () => {
    contract.requestPermissionMultisig("ST1USER", "query-global", contract.blockHeight + 100);
    contract.caller = "ST1SUPPLIER";
    contract.state.orgRoles.set("ST1SUPPLIER", { role: "supplier", verified: true, orgId: 1 });
    const result = contract.voteOnPermission(0, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ROLE_MISMATCH);
  });

  it("rejects duplicate vote", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    contract.state.orgRoles.set("ST1VERIFIER", { role: "verifier", verified: true, orgId: 1 });
    contract.requestPermissionMultisig("ST1USER", "query-global", contract.blockHeight + 100);
    contract.caller = "ST1VERIFIER";
    contract.voteOnPermission(0, true);
    const result = contract.voteOnPermission(0, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_VOTE_ALREADY_CAST);
  });

  it("checks access successfully for granted scope", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    contract.grantPermissionSingle("ST1USER", "read-inventory", contract.blockHeight + 100);
    const result = contract.checkAccess("ST1USER", "read-inventory");
    expect(result.value).toBe(true);
  });

  it("rejects check access for unganted scope", () => {
    const result = contract.checkAccess("ST1USER", "read-inventory");
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("rejects revoke without authority", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    contract.grantPermissionSingle("ST1USER", "read-inventory", contract.blockHeight + 100);
    contract.caller = "ST3FAKE";
    const result = contract.revokeScope("ST1USER", "read-inventory");
    expect(result.ok).toBe(false);
  });

  it("revokes all permissions successfully", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    contract.grantPermissionSingle("ST1USER", "read-inventory", contract.blockHeight + 100);
    contract.grantPermissionSingle("ST1USER", "write-stock", contract.blockHeight + 100);
    contract.revokeAllPermissions("ST1USER");
    expect(contract.getUserPermissions("ST1USER")).toBeNull();
  });

  it("checks expiry correctly", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    contract.grantPermissionSingle("ST1USER", "read-inventory", contract.blockHeight - 1);
    let result = contract.isExpired("ST1USER");
    expect(result.value).toBe(true);
    contract.blockHeight = 500;
    contract.grantPermissionSingle("ST1USER", "read-inventory", 2000);
    result = contract.isExpired("ST1USER");
    expect(result.value).toBe(false);
  });

  it("handles Clarity type conversions", () => {
    const roleCV = stringAsciiCV("admin");
    const scopeCV = stringAsciiCV("read-inventory");
    const expiryCV = uintCV(100);
    const principalCVTest = principalCV("ST000000000000000000002AMW42H");
    expect(roleCV.value).toBe("admin");
    expect(scopeCV.value).toBe("read-inventory");
    expect(expiryCV.value.toString()).toBe("100");
    expect(principalCVTest.value).toBe("ST000000000000000000002AMW42H");
  });

  it("rejects grant when max scopes exceeded", () => {
    contract.setAuthority("ST2AUTHORITY");
    contract.caller = "ST2AUTHORITY";
    contract.setMaxScopes(1);
    contract.grantPermissionSingle("ST1USER", "read-inventory", contract.blockHeight + 100);
    const result = contract.grantPermissionSingle("ST1USER", "write-stock", contract.blockHeight + 100);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_MAX_SCOPES_EXCEEDED);
  });

  it("rejects multisig request with invalid expiry", () => {
    const result = contract.requestPermissionMultisig("ST1USER", "audit-logs", contract.blockHeight - 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_EXPIRY);
  });

  it("rejects vote on non-existent vote", () => {
    contract.caller = "ST1VERIFIER";
    contract.state.orgRoles.set("ST1VERIFIER", { role: "verifier", verified: true, orgId: 1 });
    const result = contract.voteOnPermission(999, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_VOTE_NOT_FOUND);
  });
});