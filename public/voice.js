'use strict';
// Voice chat v1 (Sensei 2026-11-19, staging trial): WebRTC mesh
// VoiceManager. Audio-only, peer-to-peer; the game server only relays
// signaling (offer/answer/ICE) and never hears any audio. NOTHING is
// recorded anywhere — streams are live only and die with the room.
// UMD like backguard.js: required by the Node test suite with fake
// WebRTC deps, loaded as a plain <script> before app.js in the browser.
// The DOM wiring (mic buttons, seat badges, bottom sheet, earphone
// hint) lives in app.js and only calls into this module.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VoiceChat = factory();
}(typeof window !== 'undefined' ? window : globalThis, function () {
  // Public STUN only in v1 — no TURN (Sensei: measure first, §11).
  const STUN_URLS = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'];
  // ICE trickle is batched per tick so it can never trip the server's
  // 20 msg/s limit (one voice_ice message per tick across all peers).
  const ICE_BATCH_MS = 100;
  const ICE_BATCH_MAX = 20; // validator cap per voice_ice message
  const SPEAK_POLL_MS = 150;
  const SPEAK_ON = 0.03; // RMS above this = speaking
  const SPEAK_OFF = 0.015; // RMS below this = silent (hysteresis)
  const SPEAK_HANGOVER_MS = 300; // stay "speaking" briefly after dropping

  // RMS loudness of time-domain samples (Uint8Array, 128 = silence).
  // Pure — unit-tested.
  function rmsOf(samples) {
    if (!samples || samples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = (samples[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / samples.length);
  }

  function createVoiceManager(deps) {
    deps = deps || {};
    const send = deps.send || function () {};
    const emit = deps.emit || function () {};
    const createPC = deps.createPC || function () { throw new Error('no RTCPeerConnection'); };
    const getUserMedia = deps.getUserMedia || function () { return Promise.reject(new Error('no getUserMedia')); };
    const createAudio = deps.createAudio || function () { throw new Error('no audio element'); };
    const audioContainer = deps.audioContainer || null;
    const createAnalyser = deps.createAnalyser || function () { return null; };
    const setIntervalFn = deps.setInterval || setInterval;
    const clearIntervalFn = deps.clearInterval || clearInterval;
    const setTimeoutFn = deps.setTimeout || setTimeout;
    const clearTimeoutFn = deps.clearTimeout || clearTimeout;
    const nowFn = deps.now || Date.now;

    let myId = null;
    let active = false; // voice joined in this room
    let micOn = false;
    let everJoined = false; // first-ever mic-on drives the earphone hint
    let localStream = null;
    let localAnalyser = null;
    let localSpeaking = false;
    let localLastSpeakAt = 0;
    // peerId -> { pc, audio, analyser, muted, speaking, lastSpeakAt,
    //             pendingCandidates[], localMuted }
    const peers = new Map();
    // Local mutes outlive the peer record: muting a player who has not
    // joined voice yet must still hold when they join (their record is
    // created fresh from voice_peers / voice_peer_joined). Player ids
    // are unique per session, so a stale entry can never match a new
    // player — no clearing needed on leaveRoom.
    const localMutedIds = new Set();
    let iceQueue = []; // [{ to, candidate }] — flushed per ICE_BATCH_MS
    let iceTimer = null;
    let speakTimer = null;

    function startSpeakPoll() {
      if (speakTimer) return;
      speakTimer = setIntervalFn(pollSpeaking, SPEAK_POLL_MS);
    }
    function stopSpeakPoll() {
      if (!speakTimer) return;
      clearIntervalFn(speakTimer);
      speakTimer = null;
    }

    // One speaking check for a single analyser: hysteresis + hangover
    // so the ring neither flickers on noise nor drops between words.
    function checkSpeaking(rec, analyser, now) {
      if (!analyser) return rec.speaking;
      const rms = analyser.getRms();
      if (rms > SPEAK_ON) {
        rec.lastSpeakAt = now;
        return true;
      }
      if (rms < SPEAK_OFF && now - rec.lastSpeakAt > SPEAK_HANGOVER_MS) return false;
      return rec.speaking;
    }

    function pollSpeaking() {
      if (!active) return;
      const now = nowFn();
      if (localAnalyser) {
        const rec = { speaking: localSpeaking, lastSpeakAt: localLastSpeakAt };
        const next = checkSpeaking(rec, localAnalyser, now);
        localLastSpeakAt = rec.lastSpeakAt;
        if (next !== localSpeaking) {
          localSpeaking = next;
          emit({ type: 'speaking', id: myId, speaking: next });
        }
      }
      for (const [id, peer] of peers) {
        if (!peer.analyser) continue;
        const next = checkSpeaking(peer, peer.analyser, now);
        if (next !== peer.speaking) {
          peer.speaking = next;
          emit({ type: 'speaking', id, speaking: next });
        }
      }
    }

    function queueIce(to, candidate) {
      iceQueue.push({ to: to, candidate: candidate });
      if (iceTimer) return;
      iceTimer = setTimeoutFn(flushIce, ICE_BATCH_MS);
    }
    function flushIce() {
      iceTimer = null;
      if (!iceQueue.length) return;
      const items = iceQueue;
      iceQueue = [];
      // Split at the validator cap — one oversized batch must never
      // drop candidates.
      for (let i = 0; i < items.length; i += ICE_BATCH_MAX) {
        send('voice_ice', { items: items.slice(i, i + ICE_BATCH_MAX) });
      }
    }

    function closePeer(id) {
      const peer = peers.get(id);
      if (!peer) return;
      peers.delete(id);
      try { if (peer.pc) peer.pc.close(); } catch { /* already closed */ }
      if (peer.analyser) { try { peer.analyser.close(); } catch { /* ignore */ } }
      if (peer.audio) {
        try { peer.audio.srcObject = null; } catch { /* ignore */ }
        if (audioContainer && peer.audio.parentNode === audioContainer) {
          audioContainer.removeChild(peer.audio);
        }
      }
    }

    function attachRemoteTrack(peerId, stream) {
      const peer = peers.get(peerId);
      if (!peer) return;
      if (peer.audio) return; // one audio element per peer
      const audio = createAudio();
      audio.srcObject = stream;
      audio.autoplay = true;
      try { audio.playsInline = true; } catch { /* old browser */ }
      audio.muted = !!peer.localMuted;
      if (audioContainer) audioContainer.appendChild(audio);
      peer.audio = audio;
      peer.analyser = createAnalyser(stream);
      // A failed play() (autoplay policy) must never throw into the
      // ontrack handler — the user gesture that joined voice normally
      // allows it, and a rejection just means this peer stays silent.
      if (audio.play) { try { const p = audio.play(); if (p && p.catch) p.catch(function () {}); } catch { /* ignore */ } }
    }

    function ensurePC(peerId) {
      let peer = peers.get(peerId);
      if (peer && peer.pc) return peer;
      const pc = createPC();
      peer = peer || { muted: false, speaking: false, lastSpeakAt: 0, pendingCandidates: [], localMuted: localMutedIds.has(peerId) };
      peer.pc = pc;
      peers.set(peerId, peer);
      pc.onicecandidate = function (ev) {
        if (ev.candidate) queueIce(peerId, ev.candidate);
      };
      pc.ontrack = function (ev) {
        if (ev.streams && ev.streams[0]) attachRemoteTrack(peerId, ev.streams[0]);
      };
      pc.oniceconnectionstatechange = function () {
        if (pc.iceConnectionState === 'failed') emit({ type: 'iceFailed', id: peerId });
      };
      if (localStream) {
        localStream.getTracks().forEach(function (t) { pc.addTrack(t, localStream); });
      }
      return peer;
    }

    function flushPendingCandidates(peerId) {
      const peer = peers.get(peerId);
      if (!peer || !peer.pc || !peer.pc.remoteDescription) return;
      const queued = peer.pendingCandidates;
      peer.pendingCandidates = [];
      for (const c of queued) {
        if (c === null) continue;
        try { peer.pc.addIceCandidate(c); } catch { /* stale candidate */ }
      }
    }

    async function callPeer(peerId) {
      const peer = ensurePC(peerId);
      try {
        const offer = await peer.pc.createOffer();
        await peer.pc.setLocalDescription(offer);
        send('voice_offer', { to: peerId, sdp: peer.pc.localDescription });
      } catch (e) {
        emit({ type: 'iceFailed', id: peerId });
      }
    }

    // Glare guard: with the newcomer-calls rule both sides offer only
    // when rejoining at the same moment. The lexicographically smaller
    // playerId is polite (rolls its own offer back and takes the
    // incoming one); the other side ignores the incoming offer — one
    // side always wins, so the pair can never deadlock.
    async function onOffer(from, sdp) {
      const peer = ensurePC(from);
      if (peer.pc.signalingState !== 'stable') {
        if (myId !== null && from !== null && myId < from) {
          try { await peer.pc.setLocalDescription({ type: 'rollback' }); } catch { /* no offer to roll back */ }
        } else {
          return; // impolite side: our outgoing offer wins
        }
      }
      try {
        await peer.pc.setRemoteDescription(sdp);
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        send('voice_answer', { to: from, sdp: peer.pc.localDescription });
        flushPendingCandidates(from);
      } catch (e) {
        emit({ type: 'iceFailed', id: from });
      }
    }

    async function onAnswer(from, sdp) {
      const peer = peers.get(from);
      if (!peer || !peer.pc) return;
      if (peer.pc.signalingState !== 'have-local-offer') return; // stale answer
      try {
        await peer.pc.setRemoteDescription(sdp);
        flushPendingCandidates(from);
      } catch (e) {
        emit({ type: 'iceFailed', id: from });
      }
    }

    function onIce(from, candidate) {
      if (candidate === null || candidate === undefined) return; // end-of-candidates
      const peer = peers.get(from);
      if (!peer || !peer.pc) return;
      if (!peer.pc.remoteDescription) {
        peer.pendingCandidates.push(candidate);
        return;
      }
      try { peer.pc.addIceCandidate(candidate); } catch { /* stale candidate */ }
    }

    async function join(id) {
      if (active) return true;
      myId = id;
      let stream;
      try {
        stream = await getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (e) {
        emit({ type: 'micDenied' });
        return false;
      }
      localStream = stream;
      localAnalyser = createAnalyser(stream);
      active = true;
      micOn = true;
      const first = !everJoined;
      everJoined = true;
      send('voice_join', {});
      startSpeakPoll();
      emit({ type: 'mic', on: true, first: first });
      return true;
    }

    function leaveRoom() {
      stopSpeakPoll();
      if (iceTimer) { clearTimeoutFn(iceTimer); iceTimer = null; }
      iceQueue = [];
      for (const id of [...peers.keys()]) closePeer(id);
      if (localAnalyser) { try { localAnalyser.close(); } catch { /* ignore */ } }
      localAnalyser = null;
      if (localStream) {
        localStream.getTracks().forEach(function (t) { try { t.stop(); } catch { /* ignore */ } });
        localStream = null;
      }
      localSpeaking = false;
      active = false;
      micOn = false;
    }

    // Re-sync after a socket reconnect: the peer connections may have
    // survived (audio is P2P), but the server-side peer list may have
    // moved — re-join so voice_peers answers with the current list.
    // A dead local stream (frozen tab) re-acquires the mic instead.
    async function rejoin() {
      if (!active || !myId) return;
      const alive = localStream && localStream.getAudioTracks().some(function (t) { return t.readyState === 'live'; });
      if (!alive) {
        const wasMicOn = micOn;
        leaveRoom();
        await join(myId);
        if (!wasMicOn) await toggleMic();
        return;
      }
      send('voice_join', {});
    }

    async function toggleMic(id) {
      if (!active) return join(id || myId);
      micOn = !micOn;
      if (localStream) {
        localStream.getTracks().forEach(function (t) { t.enabled = micOn; });
      }
      send('voice_state', { muted: !micOn });
      emit({ type: 'mic', on: micOn, first: false });
      return micOn;
    }

    function setLocalMuted(peerId, muted) {
      if (muted) localMutedIds.add(peerId); else localMutedIds.delete(peerId);
      const peer = peers.get(peerId);
      if (peer) {
        peer.localMuted = muted;
        if (peer.audio) peer.audio.muted = muted;
      }
      emit({ type: 'localMuted', id: peerId, muted: muted });
    }

    function isLocalMuted(peerId) {
      return localMutedIds.has(peerId);
    }

    // Snapshot for the seat UI: id -> { muted, speaking, localMuted }.
    // Players absent from the map are not voice-on (mic-off badge).
    function peerStates() {
      const out = {};
      for (const [id, peer] of peers) {
        out[id] = { muted: !!peer.muted, speaking: !!peer.speaking, localMuted: !!peer.localMuted };
      }
      return out;
    }

    function handleMessage(m) {
      if (!m || typeof m.type !== 'string') return;
      switch (m.type) {
        case 'voice_peers': {
          // Newcomer calls: offer to every voice-on peer we do not
          // already have a connection with.
          const list = Array.isArray(m.peers) ? m.peers : [];
          for (const p of list) {
            const rec = peers.get(p.id) || { muted: false, speaking: false, lastSpeakAt: 0, pendingCandidates: [], localMuted: localMutedIds.has(p.id) };
            rec.muted = !!p.muted;
            if (!peers.has(p.id)) peers.set(p.id, rec);
            emit({ type: 'peer', id: p.id, joined: true, muted: !!p.muted });
            if (!rec.pc) callPeer(p.id);
          }
          break;
        }
        case 'voice_peer_joined': {
          const rec = peers.get(m.playerId) || { muted: false, speaking: false, lastSpeakAt: 0, pendingCandidates: [], localMuted: localMutedIds.has(m.playerId) };
          rec.muted = !!m.muted;
          if (!peers.has(m.playerId)) peers.set(m.playerId, rec);
          emit({ type: 'peer', id: m.playerId, joined: true, muted: !!m.muted });
          break; // they call us — never offer back (no glare)
        }
        case 'voice_peer_left': {
          closePeer(m.playerId);
          emit({ type: 'peer', id: m.playerId, joined: false });
          break;
        }
        case 'voice_offer': onOffer(m.from, m.sdp); break;
        case 'voice_answer': onAnswer(m.from, m.sdp); break;
        case 'voice_ice': onIce(m.from, m.candidate); break;
        case 'voice_state': {
          const rec = peers.get(m.from);
          if (rec) rec.muted = !!m.muted;
          emit({ type: 'peerMuted', id: m.from, muted: !!m.muted });
          break;
        }
        default: break;
      }
    }

    function destroy() {
      leaveRoom();
    }

    return {
      join: join,
      rejoin: rejoin,
      leaveRoom: leaveRoom,
      toggleMic: toggleMic,
      setLocalMuted: setLocalMuted,
      isLocalMuted: isLocalMuted,
      peerStates: peerStates,
      handleMessage: handleMessage,
      destroy: destroy,
      isActive: function () { return active; },
      isMicOn: function () { return micOn; },
      isSpeaking: function (id) { return id === myId ? localSpeaking : !!(peers.get(id) && peers.get(id).speaking); },
      // Test seams (not for production use).
      _peers: peers,
      _flushIce: flushIce,
      _pollSpeaking: pollSpeaking,
    };
  }

  // Browser defaults for app.js: real WebRTC + one shared AudioContext.
  // Never called in Node (tests pass their own deps), so referencing
  // browser globals here is safe.
  function browserDeps(send, emit) {
    let audioCtx = null;
    function getAudioCtx() {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    }
    return {
      send: send,
      emit: emit,
      createPC: function () {
        return new RTCPeerConnection({ iceServers: [{ urls: STUN_URLS }] });
      },
      getUserMedia: function (constraints) {
        return navigator.mediaDevices.getUserMedia(constraints);
      },
      createAudio: function () { return document.createElement('audio'); },
      audioContainer: document.getElementById('voice-audio'),
      createAnalyser: function (stream) {
        try {
          const ctx = getAudioCtx();
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          src.connect(analyser);
          const buf = new Uint8Array(analyser.fftSize);
          return {
            getRms: function () {
              analyser.getByteTimeDomainData(buf);
              return rmsOf(buf);
            },
            close: function () { try { src.disconnect(); } catch { /* ignore */ } },
          };
        } catch (e) {
          return null; // no analyser, no speaking ring — voice still works
        }
      },
    };
  }

  return {
    createVoiceManager: createVoiceManager,
    browserDeps: browserDeps,
    STUN_URLS: STUN_URLS,
    ICE_BATCH_MS: ICE_BATCH_MS,
    ICE_BATCH_MAX: ICE_BATCH_MAX,
    rmsOf: rmsOf,
  };
}));
