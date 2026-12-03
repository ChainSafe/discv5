import {SignableENR} from "@chainsafe/enr";
import {generateKeyPair} from "@libp2p/crypto/keys";
import {multiaddr} from "@multiformats/multiaddr";
import {expect, it, vi} from "vitest";

import {log2Distance} from "../../../src/kademlia/index.js";
import {createNodesMessage} from "../../../src/message/index.js";
import {Discv5} from "../../../src/service/service.js";
import {RequestErrorType} from "../../../src/session/index.js";

it.each(["complete", "partial"] as const)("reports the responder address for a %s NODES response", async (kind) => {
  const privateKey = await generateKeyPair("secp256k1");
  const service = Discv5.create({
    bindAddrs: {ip4: multiaddr("/ip4/127.0.0.1/udp/9000")},
    enr: SignableENR.createV4(privateKey.raw),
    privateKey,
  });
  const responder = SignableENR.createV4(new Uint8Array(32).fill(2));
  const responderAddr = multiaddr("/ip4/127.0.0.2/udp/9001");
  responder.setLocationMultiaddr(responderAddr);
  const record = SignableENR.createV4(new Uint8Array(32).fill(3));
  record.setLocationMultiaddr(multiaddr("/ip4/127.0.0.3/udp/9002"));
  const discovered = vi.fn();
  service.on("discovered", discovered);

  const session = service.sessionService;
  vi.spyOn(session, "start").mockResolvedValue();
  vi.spyOn(session, "stop").mockResolvedValue();
  vi.spyOn(session, "sendRequest").mockImplementation((contact, request) => {
    session.emit(
      "response",
      contact.nodeAddress,
      createNodesMessage(request.id, kind === "partial" ? 2 : 1, [record.toENR()])
    );
    if (kind === "partial") session.emit("requestFailed", request.id, RequestErrorType.Timeout);
  });
  await service.start();
  try {
    const result = service.sendFindNode(responder.toENR(), [log2Distance(responder.nodeId, record.nodeId)]);
    if (kind === "complete") {
      await expect(result).resolves.toEqual([record.toENR()]);
    } else {
      await expect(result).rejects.toThrow("RPC failure");
    }
    expect(discovered).toHaveBeenCalledExactlyOnceWith(record.toENR(), responderAddr);
  } finally {
    await service.stop();
  }
});
