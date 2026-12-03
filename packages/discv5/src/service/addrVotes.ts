import type {NodeId} from "@chainsafe/enr";
import {type Ip, type SocketAddress, normalizeIp} from "../util/ip.js";

/** Serialized representation of the IP:port vote from the Pong message */
type VoteID = string;

const MAX_VOTES = 200;

export class AddrVotes {
  /** Bounded by `MAX_VOTES`, on new votes evicts the oldest votes */
  private readonly votes = new Map<NodeId, {socketAddrStr: VoteID; observer: string}>();
  private readonly observers = new Map<string, NodeId>();
  /** Bounded by votes, if the vote count reaches 0, its key is deleted */
  private readonly tallies = new Map<VoteID, number>();

  constructor(private readonly addrVotesToUpdateEnr: number) {}

  /**
   * Count at most one vote per node and per source IPv4 address or IPv6 /64.
   * The observer IP must come from the authenticated response endpoint.
   * Returns true and clears all votes when the threshold is reached.
   */
  addVote(voter: NodeId, endpoint: SocketAddress, sourceIp: Ip): boolean {
    const socketAddrStr = serializeSocketAddr(endpoint);
    const ip = normalizeIp(sourceIp);
    const observer = Buffer.from(ip.type === 6 ? ip.octets.subarray(0, 8) : ip.octets).toString("hex");

    const prevVote = this.votes.get(voter);
    if (prevVote?.socketAddrStr === socketAddrStr && prevVote.observer === observer) {
      // Same vote, ignore
      return false;
    }
    this.removeVote(voter);
    const previousVoter = this.observers.get(observer);
    if (previousVoter !== undefined) {
      this.removeVote(previousVoter);
    }

    const currentTally = (this.tallies.get(socketAddrStr) ?? 0) + 1;

    // Conclude vote period if there are enough votes for an option
    if (currentTally >= this.addrVotesToUpdateEnr) {
      // If enough peers vote the same conclude the vote
      this.clear();
      return true;
    }

    // Persist vote
    this.tallies.set(socketAddrStr, currentTally);
    this.votes.set(voter, {observer, socketAddrStr});
    this.observers.set(observer, voter);

    // If there are too many votes, remove the oldest
    if (this.votes.size > MAX_VOTES) {
      const oldest = this.votes.keys().next();
      if (!oldest.done) this.removeVote(oldest.value);
    }

    return false;
  }

  /**
   * Returns the number of unique voters that have cast a vote.
   * Used by `requireMoreIpVotes` to check if we have enough votes for this family.
   */
  currentVoteCount(): number {
    return this.votes.size;
  }

  clear(): void {
    this.votes.clear();
    this.observers.clear();
    this.tallies.clear();
  }

  private removeVote(voter: NodeId): void {
    const vote = this.votes.get(voter);
    if (vote === undefined) return;
    this.votes.delete(voter);
    this.observers.delete(vote.observer);
    const {socketAddrStr} = vote;
    const nextTally = (this.tallies.get(socketAddrStr) ?? 0) - 1;
    if (nextTally <= 0) {
      this.tallies.delete(socketAddrStr);
    } else {
      this.tallies.set(socketAddrStr, nextTally);
    }
  }
}

/** Arbitrary serialization of SocketAddr, used only to tally votes */
function serializeSocketAddr(addr: SocketAddress): string {
  return `${addr.ip.type}-${Buffer.from(addr.ip.octets).toString("hex")}:${addr.port}`;
}
