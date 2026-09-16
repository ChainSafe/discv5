import {SignableENR} from "@chainsafe/enr";
import {multiaddr} from "@multiformats/multiaddr";
import {describe, expect, it} from "vitest";
import {generateKeypair} from "../../../src/index.js";
import {INodeContactType, createNodeContact, createNodeContactAt} from "../../../src/session/nodeInfo.js";

describe("createNodeContact", () => {
  const signableEnr = SignableENR.createV4(generateKeypair("secp256k1").privateKey);
  signableEnr.ip = "127.0.0.1";
  signableEnr.udp = 9000;
  signableEnr.ip6 = "::1";
  signableEnr.udp6 = 9001;
  const enr = signableEnr.toENR();

  it("contacts a dual-stack ENR over IPv4 by default", () => {
    expect(createNodeContact(enr, {ip4: true, ip6: true}).nodeAddress.socketAddr.toString()).to.equal(
      "/ip4/127.0.0.1/udp/9000"
    );
  });

  it("contacts a dual-stack ENR over IPv6 when requested", () => {
    expect(createNodeContact(enr, {ip4: true, ip6: true}, 6).nodeAddress.socketAddr.toString()).to.equal(
      "/ip6/::1/udp/9001"
    );
  });

  it("ignores the preference when only one family is bound", () => {
    expect(createNodeContact(enr, {ip4: false, ip6: true}).nodeAddress.socketAddr.toString()).to.equal(
      "/ip6/::1/udp/9001"
    );
    expect(createNodeContact(enr, {ip4: true, ip6: false}, 6).nodeAddress.socketAddr.toString()).to.equal(
      "/ip4/127.0.0.1/udp/9000"
    );
  });

  it("creates an ENR contact at a known socket address", () => {
    const contact = createNodeContactAt(enr, multiaddr("/ip6/::1/udp/9001"));
    expect(contact.type).to.equal(INodeContactType.Enr);
    expect(contact.nodeAddress.nodeId).to.equal(enr.nodeId);
    expect(contact.nodeAddress.socketAddr.toString()).to.equal("/ip6/::1/udp/9001");
  });

  it("rejects a socket address that is not a bare ip/udp multiaddr", () => {
    expect(() =>
      createNodeContactAt(enr, multiaddr(`/ip4/127.0.0.1/udp/9000/p2p/${enr.peerId.toString()}`))
    ).to.throw();
    expect(() => createNodeContactAt(enr, multiaddr("/ip4/127.0.0.1/tcp/9000"))).to.throw();
  });
});
