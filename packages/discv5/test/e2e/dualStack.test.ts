import {SignableENR} from "@chainsafe/enr";
import {generateKeyPair} from "@libp2p/crypto/keys";
import {multiaddr} from "@multiformats/multiaddr";
import {afterEach, describe, expect, it, vi} from "vitest";
import {type IDiscv5Config, defaultConfig} from "../../src/config/index.js";
import {Discv5} from "../../src/index.js";
import {INodeContactType} from "../../src/session/nodeInfo.js";
import type {BindAddrs} from "../../src/transport/index.js";

/**
 * Loopback-only dual-stack scenarios. A peer that advertises an unreachable IPv6 address next to a
 * reachable IPv4 one stands in for the common case of a bootnode reached from a host without IPv6.
 * The IPv4-mapped address is refused by an IPv6-only socket on every platform; an unrouted global
 * address like 2001:db8::1 is silently dropped by kernels that have an IPv6 default route.
 */
const unreachableIp6 = "::ffff:127.0.0.1";
describe("dual-stack peers", () => {
  const nodes: Discv5[] = [];
  let nextPort = 10200;

  type NodeOpts = {ip6?: boolean; enrIp6?: string; config?: Partial<IDiscv5Config>};

  async function startNode(opts: NodeOpts): Promise<{discv5: Discv5; enr: SignableENR; port: number}> {
    const port = nextPort++;
    const privateKey = await generateKeyPair("secp256k1");
    const enr = SignableENR.createFromPrivateKey(privateKey);
    enr.ip = "127.0.0.1";
    enr.udp = port;
    if (opts.enrIp6) {
      enr.ip6 = opts.enrIp6;
      enr.udp6 = port;
    }
    const bindAddrs: BindAddrs = opts.ip6
      ? {ip4: multiaddr(`/ip4/127.0.0.1/udp/${port}`), ip6: multiaddr(`/ip6/::1/udp/${port}`)}
      : {ip4: multiaddr(`/ip4/127.0.0.1/udp/${port}`)};
    const discv5 = Discv5.create({bindAddrs, config: opts.config, enr, privateKey});
    nodes.push(discv5);
    await discv5.start();
    return {discv5, enr, port};
  }

  afterEach(async () => {
    for (const node of nodes.splice(0)) {
      await node.stop();
    }
  });

  it("reaches a dual-stack peer over IPv4 when its IPv6 address is unreachable", async () => {
    const a = await startNode({enrIp6: "::1", ip6: true});
    const b = await startNode({enrIp6: "2001:db8::1"});

    const pong = await a.discv5.sendPing(b.enr.toENR());
    expect(pong.enrSeq).to.equal(b.enr.seq);
  });

  it("fails fast instead of timing out when the preferred family cannot be reached", async () => {
    const a = await startNode({config: {dualStackPreferredFamily: 6}, enrIp6: "::1", ip6: true});
    const b = await startNode({enrIp6: unreachableIp6});

    const start = Date.now();
    await expect(a.discv5.sendPing(b.enr.toENR())).rejects.toMatchObject({code: "SendFailed"});
    expect(Date.now() - start).to.be.lessThan(defaultConfig.requestTimeout);
  });

  it("keeps talking to a peer over the family it used to reach us", async () => {
    const a = await startNode({enrIp6: "::1", ip6: true});
    const c = await startNode({config: {dualStackPreferredFamily: 6}, enrIp6: "::1", ip6: true});

    await c.discv5.sendPing(a.enr.toENR());

    const sendRequest = vi.spyOn(a.discv5.sessionService, "sendRequest");
    await a.discv5.sendPing(c.enr.toENR());
    const contacts = sendRequest.mock.calls
      .map(([contact]) => contact)
      .filter((contact) => contact.nodeAddress.nodeId === c.enr.nodeId);
    expect(contacts.length).to.be.greaterThan(0);
    for (const contact of contacts) {
      expect(contact.type).to.equal(INodeContactType.Enr);
      expect(contact.nodeAddress.socketAddr.toString()).to.equal(`/ip6/::1/udp/${c.port}`);
    }
  });
});
