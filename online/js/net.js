/**
 * PeerJS WebRTC room networking for Импостър: Българско издание (Онлайн).
 * Host acts as authoritative game state owner and sends private role payloads per peer.
 */

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PEER_PREFIX = "impbg-";

export function generateRoomCode(length = 5) {
  let code = "";
  for (let i = 0; i < length; i += 1) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

function getPeerConstructor() {
  if (typeof window.Peer !== "function") {
    throw new Error("PeerJS не е зареден. Проверете интернет връзката си.");
  }
  return window.Peer;
}

/**
 * Create a host PeerJS room.
 */
export function createHostRoom(handlers) {
  const PeerCtor = getPeerConstructor();
  const connections = new Map();
  let peer = null;
  let roomCode = generateRoomCode();
  let destroyed = false;

  const initPeer = () => {
    if (destroyed) return;
    peer = new PeerCtor(`${PEER_PREFIX}${roomCode}`, { debug: 1 });

    peer.on("open", (id) => {
      handlers.onReady?.({ roomCode, peerId: id });
    });

    peer.on("connection", (conn) => {
      conn.on("open", () => {
        connections.set(conn.peer, conn);
        handlers.onPlayerJoin?.(conn.peer, conn.metadata || {});
      });

      conn.on("data", (data) => {
        handlers.onPlayerMessage?.(conn.peer, data);
      });

      conn.on("close", () => {
        connections.delete(conn.peer);
        handlers.onPlayerLeave?.(conn.peer);
      });

      conn.on("error", () => {
        connections.delete(conn.peer);
        handlers.onPlayerLeave?.(conn.peer);
      });
    });

    peer.on("error", (err) => {
      if (err && err.type === "unavailable-id") {
        peer.destroy();
        roomCode = generateRoomCode();
        initPeer();
        return;
      }
      handlers.onError?.(err);
    });
  };

  initPeer();

  return {
    getRoomCode: () => roomCode,
    getPeerId: () => (peer ? peer.id : null),
    sendTo: (peerId, message) => {
      const conn = connections.get(peerId);
      if (conn && conn.open) {
        conn.send(message);
      }
    },
    broadcast: (message) => {
      for (const conn of connections.values()) {
        if (conn.open) {
          conn.send(message);
        }
      }
    },
    kick: (peerId) => {
      const conn = connections.get(peerId);
      if (conn) {
        try {
          conn.send({ type: "kicked" });
        } catch {
          // Ignore send errors on closing connection.
        }
        conn.close();
        connections.delete(peerId);
      }
    },
    destroy: () => {
      destroyed = true;
      for (const conn of connections.values()) {
        conn.close();
      }
      connections.clear();
      if (peer) peer.destroy();
    },
  };
}

/**
 * Join an existing host room by 5-character room code.
 */
export function joinGuestRoom({ roomCode, playerName, onOpen, onMessage, onClose, onError }) {
  const PeerCtor = getPeerConstructor();
  const cleanCode = String(roomCode || "").trim().toUpperCase();
  const hostPeerId = `${PEER_PREFIX}${cleanCode}`;
  const peer = new PeerCtor({ debug: 1 });
  let conn = null;
  let opened = false;

  const connectTimeout = window.setTimeout(() => {
    if (!opened) {
      peer.destroy();
      onError?.(new Error("Стаята не отговаря. Проверете кода и опитайте отново."));
    }
  }, 10000);

  peer.on("open", (myId) => {
    conn = peer.connect(hostPeerId, {
      reliable: true,
      metadata: { name: playerName },
    });

    conn.on("open", () => {
      opened = true;
      clearTimeout(connectTimeout);
      onOpen?.({ peerId: myId, roomCode: cleanCode });
    });

    conn.on("data", (data) => {
      onMessage?.(data);
    });

    conn.on("close", () => {
      clearTimeout(connectTimeout);
      onClose?.();
    });

    conn.on("error", (err) => {
      clearTimeout(connectTimeout);
      onError?.(err);
    });
  });

  peer.on("error", (err) => {
    clearTimeout(connectTimeout);
    onError?.(err);
  });

  return {
    send: (message) => {
      if (conn && conn.open) {
        conn.send(message);
      }
    },
    destroy: () => {
      clearTimeout(connectTimeout);
      if (conn) conn.close();
      peer.destroy();
    },
  };
}
