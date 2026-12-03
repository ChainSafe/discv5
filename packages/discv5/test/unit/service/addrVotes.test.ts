import {createNodeId} from "@chainsafe/enr";
import {beforeEach, describe, expect, it} from "vitest";
import {AddrVotes} from "../../../src/service/addrVotes.js";
import type {Ip, SocketAddress} from "../../../src/util/ip.js";

function createIpv4Addr(port: number): SocketAddress {
  return {ip: {octets: new Uint8Array([127, 0, 0, 1]), type: 4}, port};
}

function createIpv6Addr(port: number): SocketAddress {
  return {
    ip: {
      octets: new Uint8Array([0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0, 7, 0, 8]),
      type: 6,
    },
    port,
  };
}

function observer(byte: number): Ip {
  return {octets: Uint8Array.of(192, 0, 2, byte), type: 4};
}

function createTestNodeId(byte: number): string {
  return createNodeId(Buffer.alloc(32, byte));
}

describe("AddrVotes", () => {
  let addVotes: AddrVotes;

  beforeEach(() => {
    addVotes = new AddrVotes(3);
  });

  it("should return winning vote after 3 same votes", () => {
    const addr = createIpv4Addr(30303);
    const nodeId = createTestNodeId(0);
    expect(addVotes.addVote(nodeId, addr, observer(0))).equals(false);
    // same vote, no effect
    for (let i = 0; i < 100; i++) {
      expect(addVotes.addVote(nodeId, addr, observer(0))).equals(false);
    }
    // 1 more vote, return undefined
    expect(addVotes.addVote(createTestNodeId(2), addr, observer(2))).equals(false);
    // winning vote
    expect(addVotes.addVote(createTestNodeId(3), addr, observer(3))).equals(true);
  });

  it("1 node adds 2 different vote", () => {
    const addr = createIpv4Addr(30303);
    const ipStrange: SocketAddress = {ip: addr.ip, port: 30304};
    const nodeId = createTestNodeId(0);
    expect(addVotes.addVote(nodeId, addr, observer(0))).equals(false);
    // new vote, strange one => 1st vote is deleted
    expect(addVotes.addVote(nodeId, ipStrange, observer(0))).equals(false);

    // need 3 more votes to win
    expect(addVotes.addVote(createTestNodeId(1), addr, observer(1))).equals(false);
    expect(addVotes.addVote(createTestNodeId(2), addr, observer(2))).equals(false);
    // winning vote
    expect(addVotes.addVote(createTestNodeId(3), addr, observer(3))).equals(true);
  });

  it("counts one current observation per source IPv4 address, including mapped addresses", () => {
    const endpoint = createIpv4Addr(30303);
    const mapped: Ip = {octets: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 192, 0, 2, 1), type: 6};

    expect(addVotes.addVote(createTestNodeId(1), endpoint, observer(1))).to.equal(false);
    expect(addVotes.addVote(createTestNodeId(2), endpoint, mapped)).to.equal(false);
    expect(addVotes.currentVoteCount()).to.equal(1);
    expect(addVotes.addVote(createTestNodeId(3), endpoint, observer(2))).to.equal(false);
    expect(addVotes.addVote(createTestNodeId(4), endpoint, observer(3))).to.equal(true);
  });

  it("counts one observation per IPv6 /64", () => {
    const endpoint = createIpv6Addr(30303);
    const source = (subnet: number, host: number): Ip => ({
      octets: Uint8Array.of(0x20, 1, 0x0d, 0xb8, 0, 0, 0, subnet, 0, 0, 0, 0, 0, 0, 0, host),
      type: 6,
    });
    expect(addVotes.addVote(createTestNodeId(1), endpoint, source(1, 1))).to.equal(false);
    expect(addVotes.addVote(createTestNodeId(2), endpoint, source(1, 2))).to.equal(false);
    expect(addVotes.currentVoteCount()).to.equal(1);
    expect(addVotes.addVote(createTestNodeId(3), endpoint, source(2, 1))).to.equal(false);
    expect(addVotes.addVote(createTestNodeId(4), endpoint, source(3, 1))).to.equal(true);
  });

  it("replaces prior observations when a node moves to an occupied source address", () => {
    const endpoint = createIpv4Addr(30303);
    const oldEndpoint = createIpv4Addr(30304);
    addVotes.addVote(createTestNodeId(1), oldEndpoint, observer(1));
    addVotes.addVote(createTestNodeId(2), oldEndpoint, observer(2));
    addVotes.addVote(createTestNodeId(1), endpoint, observer(2));
    expect(addVotes.currentVoteCount()).to.equal(1);
    expect(addVotes.addVote(createTestNodeId(3), endpoint, observer(1))).to.equal(false);
    expect(addVotes.addVote(createTestNodeId(4), endpoint, observer(3))).to.equal(true);
  });

  it("decrements tallies when evicting old votes beyond MAX_VOTES", () => {
    const addr = createIpv4Addr(30303);

    expect(addVotes.addVote(createTestNodeId(1), addr, observer(1))).to.equal(false);
    expect(addVotes.addVote(createTestNodeId(2), addr, observer(2))).to.equal(false);

    for (let i = 0; i < 200; i++) {
      expect(addVotes.addVote(createTestNodeId(i + 3), createIpv4Addr(31000 + i), observer(i + 3))).to.equal(false);
    }

    expect(addVotes.addVote(createTestNodeId(250), addr, observer(250))).to.equal(false);
  });

  it("currentVoteCount tracks unique voters", () => {
    const addr = createIpv4Addr(30303);

    expect(addVotes.currentVoteCount()).to.equal(0);
    addVotes.addVote(createTestNodeId(1), addr, observer(1));
    expect(addVotes.currentVoteCount()).to.equal(1);
    addVotes.addVote(createTestNodeId(2), addr, observer(2));
    expect(addVotes.currentVoteCount()).to.equal(2);

    // Re-vote from same voter doesn't increase count
    addVotes.addVote(createTestNodeId(1), addr, observer(1));
    expect(addVotes.currentVoteCount()).to.equal(2);

    // Clear resets count
    addVotes.clear();
    expect(addVotes.currentVoteCount()).to.equal(0);
  });

  it("separate vote pools do not interfere with each other", () => {
    const ip4Votes = new AddrVotes(2);
    const ip6Votes = new AddrVotes(2);
    const ip4Addr = createIpv4Addr(30303);
    const ip6Addr = createIpv6Addr(40404);

    expect(ip4Votes.addVote(createTestNodeId(1), ip4Addr, observer(1))).to.equal(false);
    expect(ip6Votes.addVote(createTestNodeId(1), ip6Addr, observer(1))).to.equal(false);

    expect(ip4Votes.addVote(createTestNodeId(2), ip4Addr, observer(2))).to.equal(true);
    expect(ip6Votes.addVote(createTestNodeId(2), ip6Addr, observer(2))).to.equal(true);
  });
});
