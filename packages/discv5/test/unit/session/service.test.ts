import {EventEmitter} from "node:events";
import {SignableENR} from "@chainsafe/enr";
import {type Multiaddr, multiaddr} from "@multiformats/multiaddr";
import {hexToBytes} from "ethereum-cryptography/utils.js";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {defaultConfig} from "../../../src/config/index.js";
import {createKeypair, generateKeypair} from "../../../src/keypair/index.js";
import {
  MessageType,
  type RequestId,
  type ResponseMessage,
  createFindNodeMessage,
  createPingMessage,
} from "../../../src/message/index.js";
import {type IPacket, PacketType, createWhoAreYouPacket} from "../../../src/packet/index.js";
import {RequestErrorType, SessionService} from "../../../src/session/index.js";
import {type NodeContact, createNodeContact} from "../../../src/session/nodeInfo.js";
import {type ITransportService, UDPTransportService} from "../../../src/transport/index.js";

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
  it("receiver should drop WhoAreYou packets from destinations without existing pending requests", async () => {
    void transport0.send(addr1, enr1.nodeId, createWhoAreYouPacket(Buffer.alloc(12), BigInt(0)));
    transport0.on("packet", () => expect.fail("transport0 should not receive any packets"));
  });
  it("should only accept WhoAreYou packets from destinations with existing pending requests", async () => {
    // TODO implement or delete this
  });
});

describe("session service send failures and probes", () => {
  const kpA = generateKeypair("secp256k1");
  const kpB = generateKeypair("secp256k1");
  const enrA = SignableENR.createV4(kpA.privateKey);
  const enrB = SignableENR.createV4(kpB.privateKey);
  enrB.ip = "127.0.0.1";
  enrB.udp = 49040;
  const contactB = (opts?: {preferFamily?: 4 | 6}): NodeContact =>
    createNodeContact(enrB.toENR(), {ip4: true, ip6: true}, opts?.preferFamily);

  /** Transport that records sends and resolves or rejects them in the given order */
  function stubTransport(outcomes: ("ok" | "fail")[]): {transport: ITransportService; sends: Multiaddr[]} {
    const sends: Multiaddr[] = [];
    const transport = Object.assign(new EventEmitter(), {
      bindAddrs: [],
      getContactableAddr: () => undefined,
      ipMode: {ip4: true, ip6: true},
      send: async (to: Multiaddr): Promise<void> => {
        sends.push(to);
        if ((outcomes.shift() ?? "ok") === "fail") {
          throw Object.assign(new Error("send ENETUNREACH"), {code: "ENETUNREACH"});
        }
      },
      start: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    }) as unknown as ITransportService;
    return {sends, transport};
  }

  async function withService(
    outcomes: ("ok" | "fail")[],
    fn: (service: SessionService, sends: Multiaddr[], failed: [RequestId, RequestErrorType][]) => Promise<void>
  ): Promise<void> {
    const {transport, sends} = stubTransport(outcomes);
    const service = new SessionService(defaultConfig, enrA, kpA, transport);
    const failed: [RequestId, RequestErrorType][] = [];
    service.on("requestFailed", (id, err) => failed.push([id, err]));
    await service.start();
    try {
      await fn(service, sends, failed);
    } finally {
      await service.stop();
    }
  }

  const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it("should fail the request at once with SendFailed when the transport cannot send", async () => {
    await withService(["fail"], async (service, _sends, failed) => {
      const request = createFindNodeMessage([0]);
      const start = Date.now();
      service.sendRequest(contactB(), request);
      await tick();
      expect(failed).to.deep.equal([[request.id, RequestErrorType.SendFailed]]);
      expect(Date.now() - start).to.be.lessThan(defaultConfig.requestTimeout / 2);
    });
  });

  it("should fail requests queued behind a request whose send failed", async () => {
    await withService(["fail"], async (service, sends, failed) => {
      const request1 = createFindNodeMessage([0]);
      const request2 = createFindNodeMessage([1]);
      service.sendRequest(contactB(), request1);
      service.sendRequest(contactB(), request2);
      await tick();
      expect(failed.map(([id]) => id)).to.deep.equal([request1.id, request2.id]);
      expect(sends.length).to.equal(1);
    });
  });

  it("should not fail queued requests when a probe fails, and should send the next one", async () => {
    await withService(["fail", "ok"], async (service, sends, failed) => {
      const probe = createPingMessage(1n);
      const request = createFindNodeMessage([0]);
      service.sendRequest(contactB(), probe, {probe: true});
      service.sendRequest(contactB(), request);
      await tick();
      expect(failed).to.deep.equal([[probe.id, RequestErrorType.SendFailed]]);
      expect(sends.length).to.equal(2);
    });
  });

  it("should keep the probe flag on a request dequeued after another completes", async () => {
    await withService(["ok", "fail", "ok"], async (service, sends, failed) => {
      const request1 = createFindNodeMessage([0]);
      const probe = createPingMessage(1n);
      const request3 = createFindNodeMessage([1]);
      const contact = contactB();
      service.sendRequest(contact, request1);
      service.sendRequest(contact, probe, {probe: true});
      service.sendRequest(contact, request3);
      await tick();
      expect(sends.length).to.equal(1);

      service["handleResponse"](contact.nodeAddress, {id: request1.id, type: MessageType.PONG} as ResponseMessage);
      await tick();
      expect(failed).to.deep.equal([[probe.id, RequestErrorType.SendFailed]]);
      expect(sends.length).to.equal(3);
    });
  });

  it("should verify a dual-stack ENR observed over either family", () => {
    const {transport} = stubTransport([]);
    const service = new SessionService(defaultConfig, enrA, kpA, transport);
    const signableEnr = SignableENR.createV4(kpB.privateKey);
    signableEnr.ip = "127.0.0.1";
    signableEnr.udp = 9000;
    signableEnr.ip6 = "::1";
    signableEnr.udp6 = 9001;
    const enr = signableEnr.toENR();
    const verify = (addr: string): boolean =>
      service["verifyEnr"](enr, {nodeId: enr.nodeId, socketAddr: multiaddr(addr)});

    expect(verify("/ip4/127.0.0.1/udp/9000")).to.be.true;
    expect(verify("/ip6/::1/udp/9001")).to.be.true;
    expect(verify("/ip4/127.0.0.1/udp/9001")).to.be.false;
    expect(verify("/ip6/::1/udp/9002")).to.be.false;
  });
});
