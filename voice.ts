import { useCallback, useEffect, useRef, useState } from 'react';
import { onChildAdded, onDisconnect, onValue, push, remove, set } from 'firebase/database';
import { refs } from './rooms';

/**
 * Peer-to-peer voice over WebRTC. Audio never touches a server and is never recorded.
 * Signalling (offer / answer / ICE) goes through Realtime Database at rooms/{code}/rtc.
 * The room host is the "caller"; the other player is the "callee".
 */

export type VoiceState = 'off' | 'starting' | 'waiting' | 'connecting' | 'live' | 'reconnecting' | 'error';

const turnUrl = import.meta.env.VITE_TURN_URL as string | undefined;
const ICE: RTCConfiguration = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    ...(turnUrl ? [{ urls: turnUrl, username: import.meta.env.VITE_TURN_USERNAME as string, credential: import.meta.env.VITE_TURN_CREDENTIAL as string }] : []),
  ],
};

export interface VoiceSnapshot {
  state: VoiceState;
  micOn: boolean;
  micDenied: boolean;
  partnerVoice: boolean;
  level: number;
  supported: boolean;
}

class VoiceChat {
  state: VoiceState = 'off';
  micOn = true;
  micDenied = false;
  partnerVoice = false;
  level = 0;

  private pc: RTCPeerConnection | null = null;
  private stream: MediaStream | null = null;
  private audio: HTMLAudioElement | null = null;
  private unsubs: Array<() => void> = [];
  private sid = '';
  private handledOffer = '';
  private handledAnswer = '';
  private lastRestart = 0;
  private ice: { sid: string; c: RTCIceCandidateInit }[] = [];
  private remoteSet = false;
  private analyser: AnalyserNode | null = null;
  private actx: AudioContext | null = null;
  private meter?: number;
  private failTimer?: number;
  private active = false;

  constructor(
    private code: string,
    private uid: string,
    private isCaller: boolean,
    private onChange: () => void,
  ) {}

  private set(s: VoiceState) {
    this.state = s;
    this.onChange();
  }

  async start() {
    if (this.active) return;
    this.active = true;
    this.set('starting');
    await this.acquireMic();
    this.audio = new Audio();
    this.audio.autoplay = true;
    (this.audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
    const code = this.code;
    const readyRef = refs.room(code, `rtc/ready/${this.uid}`);
    try {
      await set(readyRef, true);
      await onDisconnect(readyRef).remove();
    } catch {
      this.set('error');
      return;
    }
    this.set('waiting');

    this.unsubs.push(
      onValue(refs.room(code, 'rtc/ready'), (s) => {
        const v = (s.val() ?? {}) as Record<string, boolean>;
        const partner = Object.entries(v).some(([k, on]) => k !== this.uid && on);
        const changed = partner !== this.partnerVoice;
        this.partnerVoice = partner;
        if (!partner) {
          this.closePc();
          if (this.active) this.set('waiting');
        } else if (this.isCaller && !this.pc) {
          void this.callerOffer();
        } else if (changed) this.onChange();
      }),
      onValue(refs.room(code, 'rtc/offer'), (s) => {
        const o = s.val() as { sid: string; sdp: string; from: string } | null;
        if (!o || this.isCaller || o.from === this.uid || o.sid === this.handledOffer) return;
        this.handledOffer = o.sid;
        void this.answerOffer(o);
      }),
      onValue(refs.room(code, 'rtc/answer'), (s) => {
        const a = s.val() as { sid: string; sdp: string; from: string } | null;
        if (!a || !this.isCaller || a.sid !== this.sid || a.sid === this.handledAnswer || !this.pc) return;
        this.handledAnswer = a.sid;
        void this.pc
          .setRemoteDescription({ type: 'answer', sdp: a.sdp })
          .then(() => {
            this.remoteSet = true;
            this.flushIce();
          })
          .catch(() => this.scheduleRestart());
      }),
      onChildAdded(refs.room(code, 'rtc/ice'), (s) => {
        const v = s.val() as { sid: string; c: string; from: string } | null;
        if (!v || v.from === this.uid) return;
        try {
          this.ice.push({ sid: v.sid, c: JSON.parse(v.c) });
        } catch {
          return;
        }
        this.flushIce();
      }),
      onValue(refs.room(code, 'rtc/restart'), (s) => {
        const r = s.val() as { from: string; n: number } | null;
        if (!r || !this.isCaller || r.from === this.uid || r.n <= this.lastRestart) return;
        this.lastRestart = r.n;
        if (this.partnerVoice) void this.callerOffer();
      }),
    );
  }

  private async acquireMic() {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.micDenied = true;
      return;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      this.micDenied = false;
      this.stream.getAudioTracks().forEach((t) => (t.enabled = this.micOn));
      this.startMeter();
    } catch {
      this.stream = null;
      this.micDenied = true; // listen-only mode: the player can still hear the partner
    }
    this.onChange();
  }

  /** Retry microphone permission after a denial. */
  async retryMic() {
    if (this.stream) return;
    await this.acquireMic();
    if (this.stream && this.active) this.restart();
  }

  private startMeter() {
    if (!this.stream) return;
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.actx = new AC();
      const src = this.actx.createMediaStreamSource(this.stream);
      this.analyser = this.actx.createAnalyser();
      this.analyser.fftSize = 256;
      src.connect(this.analyser);
      const buf = new Uint8Array(this.analyser.frequencyBinCount);
      this.meter = window.setInterval(() => {
        if (!this.analyser) return;
        this.analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const b of buf) peak = Math.max(peak, Math.abs(b - 128));
        const lvl = this.micOn ? Math.min(1, peak / 60) : 0;
        if (Math.abs(lvl - this.level) > 0.08) {
          this.level = lvl;
          this.onChange();
        }
      }, 120);
    } catch {
      /* meter is cosmetic */
    }
  }

  setMic(on: boolean) {
    this.micOn = on;
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = on));
    if (!on) this.level = 0;
    this.onChange();
  }

  private flushIce() {
    if (!this.pc || !this.remoteSet) return;
    const rest: typeof this.ice = [];
    for (const it of this.ice) {
      if (it.sid === this.sid) void this.pc.addIceCandidate(it.c).catch(() => undefined);
      else if (it.sid > this.sid) rest.push(it); // from a newer session, keep
    }
    this.ice = rest;
  }

  private makePc(): RTCPeerConnection {
    this.closePc();
    const pc = new RTCPeerConnection(ICE);
    const track = this.stream?.getAudioTracks()[0];
    if (track && this.stream) pc.addTrack(track, this.stream);
    else pc.addTransceiver('audio', { direction: 'recvonly' });
    const sid = this.sid;
    pc.onicecandidate = (e) => {
      if (e.candidate && this.sid === sid) {
        void push(refs.room(this.code, 'rtc/ice'), { sid, from: this.uid, c: JSON.stringify(e.candidate.toJSON()) }).catch(() => undefined);
      }
    };
    pc.ontrack = (e) => {
      if (this.audio) {
        this.audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
        void this.audio.play().catch(() => undefined);
      }
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      window.clearTimeout(this.failTimer);
      if (pc.connectionState === 'connected') this.set('live');
      else if (pc.connectionState === 'connecting') this.set('connecting');
      else if (pc.connectionState === 'failed') this.scheduleRestart(500);
      else if (pc.connectionState === 'disconnected') {
        this.set('reconnecting');
        this.scheduleRestart(4000);
      }
    };
    this.pc = pc;
    this.remoteSet = false;
    return pc;
  }

  private scheduleRestart(delay = 1500) {
    window.clearTimeout(this.failTimer);
    this.failTimer = window.setTimeout(() => this.restart(), delay);
  }

  private restart() {
    if (!this.active || !this.partnerVoice) return;
    this.set('reconnecting');
    if (this.isCaller) void this.callerOffer();
    else void set(refs.room(this.code, 'rtc/restart'), { from: this.uid, n: Date.now() }).catch(() => undefined);
  }

  private async callerOffer() {
    if (!this.active) return;
    try {
      this.sid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      this.set('connecting');
      await remove(refs.room(this.code, 'rtc/answer')).catch(() => undefined);
      await remove(refs.room(this.code, 'rtc/ice')).catch(() => undefined);
      const pc = this.makePc();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await set(refs.room(this.code, 'rtc/offer'), { sid: this.sid, sdp: offer.sdp ?? '', from: this.uid });
    } catch {
      this.set('error');
      this.scheduleRestart(3000);
    }
  }

  private async answerOffer(o: { sid: string; sdp: string }) {
    if (!this.active) return;
    try {
      this.sid = o.sid;
      this.set('connecting');
      const pc = this.makePc();
      await pc.setRemoteDescription({ type: 'offer', sdp: o.sdp });
      this.remoteSet = true;
      this.flushIce();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await set(refs.room(this.code, 'rtc/answer'), { sid: o.sid, sdp: answer.sdp ?? '', from: this.uid });
    } catch {
      this.set('error');
      this.scheduleRestart(3000);
    }
  }

  private closePc() {
    window.clearTimeout(this.failTimer);
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.onicecandidate = null;
      this.pc.ontrack = null;
      this.pc.close();
      this.pc = null;
    }
    this.remoteSet = false;
  }

  async stop() {
    this.active = false;
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.closePc();
    window.clearInterval(this.meter);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.actx?.close().catch(() => undefined);
    this.actx = null;
    this.analyser = null;
    if (this.audio) {
      this.audio.srcObject = null;
      this.audio = null;
    }
    this.level = 0;
    this.partnerVoice = false;
    const readyRef = refs.room(this.code, `rtc/ready/${this.uid}`);
    await onDisconnect(readyRef).cancel().catch(() => undefined);
    await remove(readyRef).catch(() => undefined);
    if (this.isCaller) {
      await remove(refs.room(this.code, 'rtc/offer')).catch(() => undefined);
      await remove(refs.room(this.code, 'rtc/answer')).catch(() => undefined);
    }
    this.set('off');
  }
}

export function useVoice(code: string, uid: string, hostUid: string | undefined) {
  const chatRef = useRef<VoiceChat | null>(null);
  const [snap, setSnap] = useState<VoiceSnapshot>({
    state: 'off',
    micOn: true,
    micDenied: false,
    partnerVoice: false,
    level: 0,
    supported: typeof RTCPeerConnection !== 'undefined' && !!navigator.mediaDevices,
  });

  const publish = useCallback(() => {
    const c = chatRef.current;
    if (!c) return;
    setSnap((s) => ({ ...s, state: c.state, micOn: c.micOn, micDenied: c.micDenied, partnerVoice: c.partnerVoice, level: c.level }));
  }, []);

  useEffect(() => {
    const c = new VoiceChat(code, uid, !!hostUid && hostUid === uid, publish);
    chatRef.current = c;
    return () => {
      void c.stop();
      chatRef.current = null;
    };
  }, [code, uid, hostUid, publish]);

  return {
    ...snap,
    toggleVoice: useCallback(() => {
      const c = chatRef.current;
      if (!c) return;
      if (c.state === 'off') void c.start();
      else if (c.state === 'error') void c.stop().then(() => c.start());
      else void c.stop();
    }, []),
    toggleMic: useCallback(() => {
      const c = chatRef.current;
      if (!c) return;
      if (c.micDenied) void c.retryMic();
      else c.setMic(!c.micOn);
    }, []),
  };
}
