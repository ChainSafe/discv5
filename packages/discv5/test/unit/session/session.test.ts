import {SignableENR} from "@chainsafe/enr";
import {randomBytes} from "@noble/hashes/utils.js";
import {describe, expect, it} from "vitest";
import {generateKeypair} from "../../../src/keypair/index.js";
import {generateSessionKeys, idSign} from "../../../src/session/crypto.js";
import {Session} from "../../../src/session/session.js";

describe("session", () => {
  const localKp = generateKeypair("secp256k1");
  const remoteKp = generateKeypair("secp256k1");
  const otherKp = generateKeypair("secp256k1");

  const localEnr = SignableENR.createV4(localKp.privateKey);
  const remoteEnr = SignableENR.createV4(remoteKp.privateKey);
  const otherEnr = SignableENR.createV4(otherKp.privateKey);

  const challengeData = randomBytes(63);

  // The remote answers our challenge with a handshake signed by its key and carrying its record
  function establish(srcId: string): [Session, unknown] {
    const [, , ephPubkey] = generateSessionKeys(remoteEnr.nodeId, localEnr.nodeId, localKp, challengeData);
    const idSignature = idSign(remoteKp, challengeData, ephPubkey, localEnr.nodeId);
    return Session.establishFromChallenge(
      localKp,
      localEnr.nodeId,
      srcId,
      {data: challengeData},
      idSignature,
      ephPubkey,
      remoteEnr.encode()
    );
  }

  it("should establish a session when the handshake record belongs to the sender", () => {
    const [, enr] = establish(remoteEnr.nodeId);
    expect(enr).to.deep.equal(remoteEnr.toENR());
  });

  it("should reject a handshake whose record does not belong to the sender", () => {
    expect(() => establish(otherEnr.nodeId)).to.throw("Handshake record node id does not match the source node id");
  });
});
