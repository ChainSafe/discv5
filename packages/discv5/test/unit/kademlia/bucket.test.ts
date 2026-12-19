import {type ENR, SignableENR} from "@chainsafe/enr";
import {describe, expect, it} from "vitest";
import {generateKeypair} from "../../../src/index.js";
import {Bucket} from "../../../src/kademlia/bucket.js";
import {MAX_NODES_PER_BUCKET, PENDING_TIMEOUT} from "../../../src/kademlia/constants.js";
import {EntryStatus, InsertResult} from "../../../src/kademlia/types.js";

function randomENR(): ENR {
  const keypair = generateKeypair("secp256k1");
  return SignableENR.createV4(keypair.privateKey).toENR();
}

describe("Bucket.removeByIndex", () => {
  it("should keep disconnected nodes before connected nodes after removing the first of two connected nodes", () => {
    const bucket = new Bucket(PENDING_TIMEOUT);
    const c0 = randomENR();
    const c1 = randomENR();
    const d0 = randomENR();

    expect(bucket.add(c0, EntryStatus.Connected)).toBe(InsertResult.Inserted);
    expect(bucket.add(c1, EntryStatus.Connected)).toBe(InsertResult.Inserted);

    bucket.removeByIndex(0);

    expect(bucket.add(d0, EntryStatus.Disconnected)).toBe(InsertResult.Inserted);

    expect(bucket.rawValues().map((e) => e.status)).toEqual([EntryStatus.Disconnected, EntryStatus.Connected]);
    expect(bucket.rawValues().map((e) => e.value.nodeId)).toEqual([d0.nodeId, c1.nodeId]);
  });

  it("should reset firstConnectedIndex when removing the only connected node", () => {
    const bucket = new Bucket(PENDING_TIMEOUT);
    const c0 = randomENR();
    const d0 = randomENR();

    expect(bucket.add(c0, EntryStatus.Connected)).toBe(InsertResult.Inserted);
    bucket.removeByIndex(0);

    expect(bucket.add(d0, EntryStatus.Disconnected)).toBe(InsertResult.Inserted);
    expect(bucket.rawValues().map((e) => e.status)).toEqual([EntryStatus.Disconnected]);
  });

  it("should not allow a pending eviction to target a connected node after removing a connected peer", () => {
    const bucket = new Bucket(PENDING_TIMEOUT);
    const c0 = randomENR();
    const c1 = randomENR();

    bucket.add(c0, EntryStatus.Connected);
    bucket.add(c1, EntryStatus.Connected);
    bucket.removeByIndex(0);

    for (let i = 0; i < MAX_NODES_PER_BUCKET - 1; i++) {
      expect(bucket.add(randomENR(), EntryStatus.Disconnected)).toBe(InsertResult.Inserted);
    }

    expect(bucket.rawValues()[0].status).toBe(EntryStatus.Disconnected);
  });
});
