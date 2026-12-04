import {bytesToHex} from "ethereum-cryptography/utils.js";
import {describe, expect, it} from "vitest";
import {decodeWhoAreYouAuthdata, encodeWhoAreYouAuthdata} from "../../../src/packet/index.js";

describe("WHOAREYOU authdata", () => {
  const idNonce = new Uint8Array(16).fill(1);

  it("should encode enr-seq as a big-endian uint64", () => {
    const authdata = encodeWhoAreYouAuthdata({enrSeq: 1n, idNonce});
    expect(bytesToHex(authdata.slice(16))).to.equal("0000000000000001");
  });

  for (const enrSeq of [0n, 1n, 255n, 256n, 2n ** 56n, 2n ** 64n - 1n]) {
    it(`should round-trip enr-seq ${enrSeq}`, () => {
      const decoded = decodeWhoAreYouAuthdata(encodeWhoAreYouAuthdata({enrSeq, idNonce}));
      expect(decoded.enrSeq).to.equal(enrSeq);
      expect(decoded.idNonce).to.deep.equal(idNonce);
    });
  }
});
