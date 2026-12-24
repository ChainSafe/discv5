import * as Rlp from "@ethereumjs/rlp";
import {generateKeyPair} from "@libp2p/crypto/keys";
import {peerIdFromString} from "@libp2p/peer-id";
import {multiaddr} from "@multiformats/multiaddr";
import {bytesToHex, hexToBytes, utf8ToBytes} from "ethereum-cryptography/utils.js";
import {beforeEach, describe, expect, it} from "vitest";
import {type BaseENR, ENR, SignableENR, getV4Crypto} from "../../src/index.js";

describe("ENR spec test vector", () => {
  // spec enr https://eips.ethereum.org/EIPS/eip-778
  const privateKey = hexToBytes("b71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291");
  const publicKey = getV4Crypto().publicKey(privateKey);
  const text =
    "enr:-IS4QHCYrYZbAKWCBRlAy5zzaDZXJBGkcnh4MHcBFZntXNFrdvJjX04jRzjzCBOonrkTfj499SZuOh8R33Ls8RRcy5wBgmlkgnY0gmlwhH8AAAGJc2VjcDI1NmsxoQPKY0yuDUmstAHYpMa2_oxVtw0RW_QAdpzBQA8yWM0xOIN1ZHCCdl8";
  const seq = BigInt(1);
  const signature = hexToBytes(
    "7098ad865b00a582051940cb9cf36836572411a47278783077011599ed5cd16b76f2635f4e234738f30813a89eb9137e3e3df5266e3a1f11df72ecf1145ccb9c"
  );
  const kvs = new Map(
    Object.entries({
      id: utf8ToBytes("v4"),
      ip: hexToBytes("7f000001"),
      secp256k1: publicKey,
      udp: hexToBytes((30303).toString(16)),
    })
  );
  const nodeId = "a448f24c6d18e575453db13171562b71999873db5b286df957af199ec94617f7";

  it("should properly round trip decode and encode", () => {
    expect(ENR.decodeTxt(text).encodeTxt()).to.equal(text);
    expect(SignableENR.decodeTxt(text, privateKey).encodeTxt()).to.equal(text);
  });
  it("should properly round trip to/from object", () => {
    const enr = new ENR(kvs, seq, signature);
    expect(ENR.fromObject(enr.toObject())).to.deep.equal(enr);

    const signableEnr = new SignableENR(kvs, seq, privateKey);
    expect(SignableENR.fromObject(signableEnr.toObject())).to.deep.equal(signableEnr);
  });

  it("should properly create and encode", () => {
    expect(new SignableENR(kvs, seq, privateKey, signature).encodeTxt()).to.equal(text);
  });

  it("should properly compute the node id", () => {
    expect(ENR.decodeTxt(text).nodeId).to.equal(nodeId);
    expect(SignableENR.decodeTxt(text, privateKey).nodeId).to.equal(nodeId);
  });

  it("should properly decode values", () => {
    function expectENRValuesMatch(enr: BaseENR): void {
      expect(enr.udp).to.equal(30303);
      expect(enr.ip).to.equal("127.0.0.1");
      expect(enr.seq).to.equal(seq);
      expect(enr.signature).to.deep.equal(signature);
      expect(enr.kvs.get("secp256k1")).to.deep.equal(publicKey);
      expect(enr.publicKey).to.deep.equal(publicKey);
    }
    const enr = ENR.decodeTxt(text);
    const signableEnr = SignableENR.decodeTxt(text, privateKey);
    expectENRValuesMatch(enr);
    expectENRValuesMatch(signableEnr);
  });
});

describe("ENR multiaddr support", () => {
  const privateKey = hexToBytes("b71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291");
  let record: SignableENR;

  beforeEach(() => {
    record = SignableENR.createV4(privateKey);
  });

  describe("port values", () => {
    beforeEach(() => {
      record.ip = "127.0.0.1";
    });

    it("should decode a one-byte port", () => {
      record.set("udp", new Uint8Array([80]));

      expect(record.udp).to.equal(80);
      expect(record.getLocationMultiaddr("udp")?.toString()).to.equal("/ip4/127.0.0.1/udp/80");
    });

    it("should decode a two-byte low port", () => {
      record.udp = 80;

      expect(record.kvs.get("udp")).to.deep.equal(new Uint8Array([0, 80]));
      expect(record.udp).to.equal(80);
      expect(record.getLocationMultiaddr("udp")?.toString()).to.equal("/ip4/127.0.0.1/udp/80");
    });

    it("should ignore invalid port values", () => {
      const invalidPorts = [new Uint8Array(), new Uint8Array([0]), new Uint8Array([0, 0]), new Uint8Array([1, 2, 3])];

      for (const port of invalidPorts) {
        record.set("udp", port);

        expect(record.udp).to.be.undefined;
        expect(record.getLocationMultiaddr("udp")).to.be.undefined;
      }
    });
  });

  it("should get / set UDP multiaddr", () => {
    const multi0 = multiaddr("/ip4/127.0.0.1/udp/30303");
    const components0 = multi0.getComponents();

    if (!components0[0].value || !components0[1].value) {
      throw new Error("invalid multiaddr");
    }
    // set underlying records
    record.ip = components0[0].value;
    record.udp = Number(components0[1].value);
    // and get the multiaddr
    expect(record.getLocationMultiaddr("udp")?.toString()).to.equal(multi0.toString());
    // set the multiaddr
    const multi1 = multiaddr("/ip4/0.0.0.0/udp/30300");
    record.setLocationMultiaddr(multi1);
    // and get the multiaddr
    expect(record.getLocationMultiaddr("udp")?.toString()).to.equal(multi1.toString());
    // and get the underlying records
    const components1 = multi1.getComponents();
    expect(record.ip).to.deep.equal(components1[0].value);
    expect(record.udp).to.deep.equal(Number(components1[1].value));
  });
  it("should get / set TCP multiaddr", () => {
    const multi0 = multiaddr("/ip4/127.0.0.1/tcp/30303");
    const components0 = multi0.getComponents();
    if (!components0[0].value || !components0[1].value) {
      throw new Error("invalid multiaddr");
    }

    // set underlying records
    record.ip = components0[0].value;
    record.tcp = Number(components0[1].value);
    // and get the multiaddr
    expect(record.getLocationMultiaddr("tcp")?.toString()).to.equal(multi0.toString());
    // set the multiaddr
    const multi1 = multiaddr("/ip4/0.0.0.0/tcp/30300");
    record.setLocationMultiaddr(multi1);
    // and get the multiaddr
    expect(record.getLocationMultiaddr("tcp")?.toString()).to.equal(multi1.toString());
    // and get the underlying records
    const components1 = multi1.getComponents();
    expect(record.ip).to.deep.equal(components1[0].value);
    expect(record.tcp).to.deep.equal(Number(components1[1].value));
  });
  it("should get / set QUIC multiaddr", () => {
    const multi0 = multiaddr("/ip4/127.0.0.1/udp/30303/quic-v1");
    const components0 = multi0.getComponents();
    if (!components0[0].value || !components0[1].value) {
      throw new Error("invalid multiaddr");
    }

    // set underlying records
    record.ip = components0[0].value;
    record.quic = Number(components0[1].value);
    // and get the multiaddr
    expect(record.getLocationMultiaddr("quic")?.toString()).to.equal(multi0.toString());
    // set the multiaddr
    const multi1 = multiaddr("/ip4/0.0.0.0/udp/30300/quic-v1");
    record.setLocationMultiaddr(multi1);
    // and get the multiaddr
    expect(record.getLocationMultiaddr("quic")?.toString()).to.equal(multi1.toString());
    // and get the underlying records
    const components1 = multi1.getComponents();
    expect(record.ip).to.deep.equal(components1[0].value);
    expect(record.quic).to.deep.equal(Number(components1[1].value));
  });

  describe("location multiaddr", async () => {
    const ip4 = "127.0.0.1";
    const ip6 = "::1";
    const tcp = 8080;
    const udp = 8080;
    const quic = 8081;

    const privateKey = await generateKeyPair("secp256k1");
    const enr = SignableENR.createFromPrivateKey(privateKey);
    enr.ip = ip4;
    enr.ip6 = ip6;
    enr.tcp = tcp;
    enr.udp = udp;
    enr.quic = quic;
    enr.tcp6 = tcp;
    enr.udp6 = udp;
    enr.quic6 = quic;

    it("should properly create location multiaddrs - udp4", () => {
      expect(enr.getLocationMultiaddr("udp4")).to.deep.equal(multiaddr(`/ip4/${ip4}/udp/${udp}`));
    });

    it("should properly create location multiaddrs - tcp4", () => {
      expect(enr.getLocationMultiaddr("tcp4")).to.deep.equal(multiaddr(`/ip4/${ip4}/tcp/${tcp}`));
    });

    it("should properly create location multiaddrs - quic4", () => {
      expect(enr.getLocationMultiaddr("quic4")).to.deep.equal(multiaddr(`/ip4/${ip4}/udp/${quic}/quic-v1`));
    });

    it("should properly create location multiaddrs - udp6", () => {
      expect(enr.getLocationMultiaddr("udp6")).to.deep.equal(multiaddr(`/ip6/${ip6}/udp/${udp}`));
    });

    it("should properly create location multiaddrs - tcp6", () => {
      expect(enr.getLocationMultiaddr("tcp6")).to.deep.equal(multiaddr(`/ip6/${ip6}/tcp/${tcp}`));
    });

    it("should properly create location multiaddrs - quic6", () => {
      expect(enr.getLocationMultiaddr("quic6")).to.deep.equal(multiaddr(`/ip6/${ip6}/udp/${quic}/quic-v1`));
    });

    it("should properly create location multiaddrs - udp", () => {
      // default to ip4
      expect(enr.getLocationMultiaddr("udp")).to.deep.equal(multiaddr(`/ip4/${ip4}/udp/${udp}`));
      // if ip6 is set, use it
      enr.ip = undefined;
      expect(enr.getLocationMultiaddr("udp")).to.deep.equal(multiaddr(`/ip6/${ip6}/udp/${udp}`));
      // if ip6 does not exist, use ip4
      enr.ip6 = undefined;
      enr.ip = ip4;
      expect(enr.getLocationMultiaddr("udp")).to.deep.equal(multiaddr(`/ip4/${ip4}/udp/${udp}`));
      enr.ip6 = ip6;
    });

    it("should properly create location multiaddrs - tcp", () => {
      // default to ip4
      expect(enr.getLocationMultiaddr("tcp")).to.deep.equal(multiaddr(`/ip4/${ip4}/tcp/${tcp}`));
      // if ip6 is set, use it
      enr.ip = undefined;
      expect(enr.getLocationMultiaddr("tcp")).to.deep.equal(multiaddr(`/ip6/${ip6}/tcp/${tcp}`));
      // if ip6 does not exist, use ip4
      enr.ip6 = undefined;
      enr.ip = ip4;
      expect(enr.getLocationMultiaddr("tcp")).to.deep.equal(multiaddr(`/ip4/${ip4}/tcp/${tcp}`));
      enr.ip6 = ip6;
    });

    it("should properly create location multiaddrs - quic", () => {
      // default to ip4
      expect(enr.getLocationMultiaddr("quic")).to.deep.equal(multiaddr(`/ip4/${ip4}/udp/${quic}/quic-v1`));
      // if ip6 is set, use it
      enr.ip = undefined;
      expect(enr.getLocationMultiaddr("quic")).to.deep.equal(multiaddr(`/ip6/${ip6}/udp/${quic}/quic-v1`));
      // if ip6 does not exist, use ip4
      enr.ip6 = undefined;
      enr.ip = ip4;
      expect(enr.getLocationMultiaddr("quic")).to.deep.equal(multiaddr(`/ip4/${ip4}/udp/${quic}/quic-v1`));
      enr.ip6 = ip6;
    });
  });

  it("should properly get enr peer id", async () => {
    const expectedPeerId = peerIdFromString("16Uiu2HAm5rokhpCBU7yBJHhMKXZ1xSVWwUcPMrzGKvU5Y7iBkmuK");
    const enr = ENR.decodeTxt(
      "enr:-LK4QDiPGwNomqUqNDaM3iHYvtdX7M5qngson6Qb2xGIg1LwC8-Nic0aQwO0rVbJt5xp32sRE3S1YqvVrWO7OgVNv0kBh2F0dG5ldHOIAAAAAAAAAACEZXRoMpA7CIeVAAAgCf__________gmlkgnY0gmlwhBKNA4qJc2VjcDI1NmsxoQKbBS4ROQ_sldJm5tMgi36qm5I5exKJFb4C8dDVS_otAoN0Y3CCIyiDdWRwgiMo"
    );
    expect(enr.peerId.toString()).to.deep.equal(expectedPeerId.toString());
  });
});

describe("ENR", () => {
  describe("decodeTxt", () => {
    it("should encodeTxt and decodeTxt", async () => {
      const privateKey = await generateKeyPair("secp256k1");
      const enr = SignableENR.createFromPrivateKey(privateKey);
      enr.setLocationMultiaddr(multiaddr("/ip4/18.223.219.100/udp/9000"));
      const txt = enr.encodeTxt();
      expect(txt.slice(0, 4)).to.be.equal("enr:");
      const enr2 = ENR.decodeTxt(txt);
      expect(bytesToHex(enr2.signature as Uint8Array)).to.be.equal(bytesToHex(enr.signature as Uint8Array));
      const mu = enr2.getLocationMultiaddr("udp");
      expect(mu?.toString()).to.be.equal("/ip4/18.223.219.100/udp/9000");
    });

    it("should decode valid enr successfully", () => {
      const txt =
        "enr:-Ku4QMh15cIjmnq-co5S3tYaNXxDzKTgj0ufusA-QfZ66EWHNsULt2kb0eTHoo1Dkjvvf6CAHDS1Di-htjiPFZzaIPcLh2F0dG5ldHOIAAAAAAAAAACEZXRoMpD2d10HAAABE________x8AgmlkgnY0gmlwhHZFkMSJc2VjcDI1NmsxoQIWSDEWdHwdEA3Lw2B_byeFQOINTZ0GdtF9DBjes6JqtIN1ZHCCIyg";
      const enr = ENR.decodeTxt(txt);
      const eth2 = enr.kvs.get("eth2") as Uint8Array;
      expect(eth2).to.not.be.undefined;
      expect(bytesToHex(eth2)).to.be.equal("f6775d0700000113ffffffffffff1f00");
    });

    it("should encodeTxt and decodeTxt ipv6 enr successfully", async () => {
      const privateKey = await generateKeyPair("secp256k1");
      const enr = SignableENR.createFromPrivateKey(privateKey);
      enr.setLocationMultiaddr(multiaddr("/ip6/aaaa:aaaa:aaaa:aaaa:aaaa:aaaa:aaaa:aaaa/udp/9000"));
      const enr2 = ENR.decodeTxt(enr.encodeTxt());
      expect(enr2.udp6).to.equal(9000);
      expect(enr2.ip6).to.equal("aaaa:aaaa:aaaa:aaaa:aaaa:aaaa:aaaa:aaaa");
    });

    it("should throw decoding error - no id", () => {
      try {
        const txt = "enr:-CYrYZbKWCBRlAy5zzaDZXJBGkcnh4MHcBFZnuXNFrdvJjX04jRzjw";
        ENR.decodeTxt(txt);
        expect.fail("Expect error here");
      } catch (err: any) {
        expect(err.message).to.be.equal("invalid RLP: encoded list too short");
      }
    });

    it("should throw decoding error - key that is not valid UTF-8", () => {
      // The key in place of secp256k1 holds the bytes 73 67 75 d5 eb ...
      try {
        const txt =
          "enr:-IS4QJ2d11eu6dC7E7LoXeLMgMP3kom1u3SE8esFSWvaHoo0dP1jg8O3-nx9ht-EO3CmG7L6OkHcMmoIh00IYWB92QABgmlkgnY0gmlwhH8AAAGJc2d11eu6dCsxoQIB_c-jQMOXsbjWkbN-kj99H57gfId5pfb4wa1qxwV4CIN1ZHCCIyk";
        ENR.decodeTxt(txt);
        expect.fail("Expect error here");
      } catch (err: any) {
        expect(err.message).to.be.equal("Decoded ENR invalid key: must be valid UTF-8 without a leading BOM");
      }
    });
  });
});

describe("ENR keys as byte strings", () => {
  const privateKey = hexToBytes("b71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291");
  const bom = [0xef, 0xbb, 0xbf];
  const id: [Uint8Array, Uint8Array] = [utf8ToBytes("id"), utf8ToBytes("v4")];
  const ip: [Uint8Array, Uint8Array] = [utf8ToBytes("ip"), Uint8Array.of(1, 2, 3, 4)];
  const key: [Uint8Array, Uint8Array] = [utf8ToBytes("secp256k1"), getV4Crypto().publicKey(privateKey)];
  const udp: [Uint8Array, Uint8Array] = [utf8ToBytes("udp"), Uint8Array.of(0x76, 0x5f)];

  /** Sign the raw pairs, in the given order, and return the encoded record */
  function record(pairs: [Uint8Array, Uint8Array][]): Uint8Array {
    const content = [Uint8Array.of(1), ...pairs.flat()];
    return Rlp.encode([getV4Crypto().sign(privateKey, Rlp.encode(content)), ...content]);
  }

  it("should decode a record and encode it again byte for byte", () => {
    const encoded = record([id, ip, key, udp]);
    const enr = ENR.decodeFromValues(Rlp.decode(encoded) as Uint8Array[]);
    expect(enr.ip).to.equal("1.2.3.4");
    expect(bytesToHex(enr.encode())).to.equal(bytesToHex(encoded));
  });

  it("should reject a record without a public key", () => {
    expect(() => ENR.decode(record([id, ip]))).to.throw("Pubkey doesn't exist");
  });

  it("should reject a key that differs from another key by a leading BOM", () => {
    const shadow: [Uint8Array, Uint8Array] = [Uint8Array.of(...bom, ...utf8ToBytes("ip")), Uint8Array.of(6, 6, 6, 6)];
    expect(() => ENR.decode(record([id, ip, key, udp, shadow]))).to.throw("Decoded ENR invalid key");
  });

  it("should reject a key that is not valid UTF-8", () => {
    const invalid: [Uint8Array, Uint8Array] = [Uint8Array.of(0xff), utf8ToBytes("x")];
    expect(() => ENR.decode(record([id, key, invalid]))).to.throw("Decoded ENR invalid key");
  });

  it("should reject an id scheme with a leading BOM", () => {
    const bomId: [Uint8Array, Uint8Array] = [utf8ToBytes("id"), Uint8Array.of(...bom, ...utf8ToBytes("v4"))];
    expect(() => ENR.decode(record([bomId, key]))).to.throw("Unknown enr id scheme");
  });
});

describe("ENR fuzzing testcases", () => {
  it("should throw error in invalid signature", () => {
    const txt =
      "enr:-Kv4QAGwOT8StqmwI5LHaIymIO4ooFKfNkEjWa0f1P8OsElgBh2Ijb-GrD_-b9W4kcPFcwyn5HEQmRcqXNqdpVo1heoBh2F0dG5ldHOIAAAAAAAAAACEZXRoMpAAAAAAAAAAAP__________gmlkgnY0gmlwhBLf22SJc2VjcDI1NmsxoQJxCnE6v_x2ekgY_uoE1rtwzvGy40mq9eD66XfHPBWgIIN1ZHCCD6A";
    try {
      ENR.decodeTxt(txt);
    } catch (e: any) {
      expect(e.message).to.equal("invalid RLP (safeSlice): end slice of Uint8Array out-of-bounds");
    }
  });
  it("should throw error in invalid sequence number", () => {
    const txt =
      "enr:-IS4QKk3X9EqxA3x83AbCiyAnSuPDMvK52dC50Hm1XGDd5tEyQhM3VcJL-PbDkDg5APz_povv0-Syqk0nancoNW-enrcq0BgmlkgnY0gmlwhH8AAAGJc2VjcDI1NmsxoQM1E5yUsp9v8Qj9tv3ZWXCvaFBvrPNdz8KPI1NhWfQWzIN1ZHCA";
    try {
      ENR.decodeTxt(txt);
    } catch (e: any) {
      expect(e.message).to.equal("invalid RLP (safeSlice): end slice of Uint8Array out-of-bounds");
    }
  });
});
