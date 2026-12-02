import {SignableENR} from "@chainsafe/enr";
import {type Multiaddr, multiaddr} from "@multiformats/multiaddr";
import {hexToBytes} from "ethereum-cryptography/utils.js";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {defaultConfig} from "../../../src/config/index.js";
import {createKeypair} from "../../../src/keypair/index.js";
import {
  type IFindNodeMessage,
  MessageType,
  createFindNodeMessage,
  createNodesMessage,
} from "../../../src/message/index.js";
import {type IPacket, PacketType, createWhoAreYouPacket} from "../../../src/packet/index.js";
import {SessionService} from "../../../src/session/index.js";
import {INodeContactType, type NodeContact, createNodeContact} from "../../../src/session/nodeInfo.js";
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
  it("should not establish a session when the requested ENR belongs to another node", async () => {
    // Endpoint leniency must not extend to a record of another node.
    await service0.stop();
    service0 = new SessionService({...defaultConfig, allowUnverifiedSessions: true}, enr0, kp0, transport0);
    await service0.start();

    const enr2 = SignableENR.createV4(
      hexToBytes("4f7e4c57d1d4fb1d6b0a6d8a2c4b4f0f1e5d6c7b8a99a0b1c2d3e4f5a6b7c8d9")
    ).toENR();

    service1.on("whoAreYouRequest", (nodeAddr, authTag) => {
      service1.sendChallenge(nodeAddr, authTag, enr0.toENR());
    });
    // Answer the first request with no nodes, and the ENR request (distance 0) with the record of another node
    const sentForeignEnr = new Promise<void>((resolve) =>
      service1.on("request", (nodeAddr, request) => {
        if (request.type !== MessageType.FINDNODE) return;
        if ((request as IFindNodeMessage).distances[0] === 0) {
          service1.sendResponse(nodeAddr, createNodesMessage(request.id, 1, [enr2]));
          resolve();
        } else {
          service1.sendResponse(nodeAddr, createNodesMessage(request.id, 1, []));
        }
      })
    );
    let established = false;
    service0.on("established", () => {
      established = true;
    });

    // Dial node 1 without its record, so service0 asks for it after the handshake
    const contact: NodeContact = {
      nodeAddress: {nodeId: enr1.nodeId, socketAddr: addr1},
      publicKey: createKeypair({publicKey: kp1.publicKey, type: "secp256k1"}),
      type: INodeContactType.Raw,
    };
    service0.sendRequest(contact, createFindNodeMessage([1]));
    await sentForeignEnr;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(established).to.equal(false);
  });
  it("receiver should drop WhoAreYou packets from destinations without existing pending requests", async () => {
    void transport0.send(addr1, enr1.nodeId, createWhoAreYouPacket(Buffer.alloc(12), BigInt(0)));
    transport0.on("packet", () => expect.fail("transport0 should not receive any packets"));
  });
  it("should only accept WhoAreYou packets from destinations with existing pending requests", async () => {
    // TODO implement or delete this
  });
});
