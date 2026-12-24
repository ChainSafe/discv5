import {SignableENR} from "@chainsafe/enr";
import {type Multiaddr, multiaddr} from "@multiformats/multiaddr";
import {hexToBytes} from "ethereum-cryptography/utils.js";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {defaultConfig} from "../../../src/config/index.js";
import {createKeypair} from "../../../src/keypair/index.js";
import {createFindNodeMessage} from "../../../src/message/index.js";
import {
  type IPacket,
  PacketType,
  createHeader,
  createWhoAreYouPacket,
  decodeHandshakeAuthdata,
  encodeHandshakeAuthdata,
} from "../../../src/packet/index.js";
import {SessionService} from "../../../src/session/index.js";
import {createNodeContact} from "../../../src/session/nodeInfo.js";
import {UDPTransportService} from "../../../src/transport/index.js";

describe("session service", () => {
  const kp0 = createKeypair({
    privateKey: hexToBytes("a93bedf04784c937059557c9dcb328f5f59fdb6e89295c30e918579250b7b01f"),
    publicKey: hexToBytes("022663242e1092ea19e6bb41d67aa69850541a623b94bbea840ddceaab39789894"),
    type: "secp256k1",
  });
  const kp1 = createKeypair({
    privateKey: hexToBytes("bd04e55f2a1424a4e69e96aad41cf763d2468d4358472e9f851569bdf47fb24c"),
    publicKey: hexToBytes("03eae9945b354e9212566bc3f2740f3a62b3e1eb227dbed809f6dc2d3ea848c82e"),
    type: "secp256k1",
  });

  const addr0 = multiaddr("/ip4/127.0.0.1/udp/49020");
  const addr1 = multiaddr("/ip4/127.0.0.1/udp/49021");

  const enr0 = SignableENR.createV4(kp0.privateKey);
  const enr1 = SignableENR.createV4(kp1.privateKey);

  enr0.setLocationMultiaddr(addr0);
  enr1.setLocationMultiaddr(addr1);

  let transport0: UDPTransportService;
  let transport1: UDPTransportService;

  let service0: SessionService;
  let service1: SessionService;

  beforeEach(async () => {
    transport0 = new UDPTransportService({bindAddrs: {ip4: addr0}, nodeId: enr0.nodeId});
    transport1 = new UDPTransportService({bindAddrs: {ip4: addr1}, nodeId: enr1.nodeId});

    service0 = new SessionService(defaultConfig, enr0, kp0, transport0);
    service1 = new SessionService(defaultConfig, enr1, kp1, transport1);

    await service0.start();
    await service1.start();
  });

  afterEach(async () => {
    await service0.stop();
    await service1.stop();
  });

  it("should negotiate a session and receive a message from a cold sender (a->RandomPacket -> b->WhoAreYou -> a->Handshake)", async () => {
    const receivedRandom = new Promise<void>((resolve) =>
      transport1.once("packet", (sender: Multiaddr, data: IPacket) => {
        expect(sender.toString()).to.equal(addr0.toString());
        expect(data.header.flag).to.equal(PacketType.Message);
        resolve();
      })
    );
    const receivedWhoAreYou = new Promise<void>((resolve) =>
      transport0.once("packet", (sender: Multiaddr, data: IPacket) => {
        expect(sender.toString()).to.equal(addr1.toString());
        expect(data.header.flag).to.equal(PacketType.WhoAreYou);
        resolve();
      })
    );
    // send a who are you when requested
    service1.on("whoAreYouRequest", (nodeAddr, authTag) => {
      service1.sendChallenge(nodeAddr, authTag, enr0.toENR());
    });
    const establishedSession = new Promise<void>((resolve) =>
      service1.once("established", (_, enr) => {
        expect(enr.encode()).to.deep.equal(enr0.encode());
        resolve();
      })
    );
    const receivedMsg = new Promise<void>((resolve) =>
      service1.once("request", () => {
        resolve();
      })
    );
    service0.sendRequest(createNodeContact(enr1.toENR(), {ip4: true, ip6: true}), createFindNodeMessage([0]));
    await Promise.all([receivedRandom, receivedWhoAreYou, establishedSession, receivedMsg]);
  });
  it("should keep the challenge after a handshake with an invalid signature", async () => {
    // send a copy of the handshake with an invalid id signature before the real one
    const send = transport0.send.bind(transport0);
    transport0.send = async (to: Multiaddr, toId: string, packet: IPacket) => {
      if (packet.header.flag === PacketType.Handshake) {
        const authdata = decodeHandshakeAuthdata(packet.header.authdata);
        const idSignature = Uint8Array.from(authdata.idSignature);
        idSignature[0] ^= 1;
        const header = createHeader(
          PacketType.Handshake,
          encodeHandshakeAuthdata({...authdata, idSignature}),
          packet.header.nonce
        );
        await send(to, toId, {...packet, header});
      }
      return send(to, toId, packet);
    };
    service1.on("whoAreYouRequest", (nodeAddr, authTag) => {
      service1.sendChallenge(nodeAddr, authTag, enr0.toENR());
    });
    const establishedSession = new Promise<void>((resolve) => service1.once("established", () => resolve()));
    const receivedMsg = new Promise<void>((resolve) => service1.once("request", () => resolve()));
    service0.sendRequest(createNodeContact(enr1.toENR(), {ip4: true, ip6: true}), createFindNodeMessage([0]));
    await Promise.all([establishedSession, receivedMsg]);
  });
  it("receiver should drop WhoAreYou packets from destinations without existing pending requests", async () => {
    void transport0.send(addr1, enr1.nodeId, createWhoAreYouPacket(Buffer.alloc(12), BigInt(0)));
    transport0.on("packet", () => expect.fail("transport0 should not receive any packets"));
  });
  it("should only accept WhoAreYou packets from destinations with existing pending requests", async () => {
    // TODO implement or delete this
  });
});
