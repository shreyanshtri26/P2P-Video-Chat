/* ============================================================
   VOCEO — client.js   (Full-Mesh P2P, up to 4 participants)
============================================================ */

const LOCAL_IP_ADDRESS = window.location.hostname; // used only in local dev

// ── DOM helpers ───────────────────────────────────────────
const $ = id => document.getElementById(id);

const btnConnect       = $("btnConnect");
const btnCreateRoom    = $("btnCreateRoom");
const btnJoinRoom      = $("btnJoinRoom");
const btnShareCall     = $("btnShareCall");
const btnToggleVideo   = $("toggleVideo");
const btnToggleAudio   = $("toggleAudio");
const btnFullscreen    = $("btnFullscreen");
const btnFlip          = $("btnFlip");
const btnScreenShare   = $("btnScreenShare");
const divRoomConfig    = $("roomConfig");
const roomDiv          = $("roomDiv");
const roomNameInput    = $("roomName");
const localVideo       = $("localVideo");
const videoGrid        = $("videoGrid");
const peerPlaceholder  = $("peerPlaceholder");
const audioBars        = $("audioBars");
const localAudioRing   = $("localAudioRing");
const callTopbar       = $("callTopbar");
const callControls     = $("callControls");
const callTimer        = $("callTimer");
const ctrlRoomName     = $("ctrlRoomName");
const roomLabel        = $("roomLabel");
const connBadge        = $("connectionBadge");
const connStatus       = $("connStatus");
const previewVideo     = $("previewVideo");
const previewMicIcon   = $("previewMicIcon");
const previewCamIcon   = $("previewCamIcon");
const previewToggleMic = $("previewToggleMic");
const previewToggleCam = $("previewToggleCam");
const previewAudioRing = $("previewAudioRing");
const audioSelect      = $("audioSelect");
const videoSelect      = $("videoSelect");

// ── Mesh State ────────────────────────────────────────────
const peers = new Map();   // peerId -> RTCPeerConnection
let myId        = null;
let myName      = "";
const peerNames = new Map(); // peerId -> display name
const nameOf = id => peerNames.get(id) || `Peer (${id.substring(0, 4)})`;
const rememberName = (id, name) => { if (name) peerNames.set(id, String(name).slice(0, 30)); };
let roomName    = null;
let localStream = null;
let localMirrored = true;
let micEnabled  = true;
let camEnabled  = true;

// ── Pinning & Chat State ──────────────────────────────────
let pinnedElement = null;
let chatOpen = false;
let unreadCount = 0;

// ── Non-call state ────────────────────────────────────────
let audioContext, analyser, audioData, animFrameId;
let callStartTime, timerInterval;
let controlsHideTimer;
let previewStream, previewAudioCtx, previewAnalyser, previewAnimFrame;

// ── ICE Servers ───────────────────────────────────────────
const getIceServers = () => {
  const baseServers = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun2.l.google.com:19302" },
    { urls: "stun:stun3.l.google.com:19302" },
    { urls: "stun:stun4.l.google.com:19302" }
  ];
  // Only add local TURN server if explicitly configured
  if (window.location.port === "8080" && LOCAL_IP_ADDRESS !== "localhost" && LOCAL_IP_ADDRESS !== "127.0.0.1") {
    baseServers.push({ urls: `stun:${LOCAL_IP_ADDRESS}:3478` });
    baseServers.push({ urls: `turn:${LOCAL_IP_ADDRESS}:3478`, username: "username", credential: "password" });
  }
  return { iceServers: baseServers };
};
const iceServers = getIceServers();

// ── Stream Constraints ────────────────────────────────────
const buildConstraints = (audioDeviceId, videoDeviceId) => ({
  audio: {
    deviceId: audioDeviceId ? { exact: audioDeviceId } : undefined,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
    sampleRate: 48000
  },
  video: {
    deviceId: videoDeviceId ? { exact: videoDeviceId } : undefined,
    width:     { ideal: 1280 },
    height:    { ideal: 720 },
    frameRate: { ideal: 30 },
    facingMode: "user"
  }
});

// ── Socket (auto-detects dev vs production) ───────────────
const isDev = window.location.port === "8080";
const socketUrl = isDev
  ? `${window.location.protocol}//${window.location.hostname}:8000`
  : `${window.location.protocol}//${window.location.host}`;

const socket = io.connect(socketUrl, {
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionAttempts: Infinity, // a sleeping free host can take a minute to wake
  reconnectionDelay: 1000
});
const on = (name, cb) => socket.on(name, cb);

// ═══════════════════════════════════════════════════════════
//  VIDEO GRID HELPERS
// ═══════════════════════════════════════════════════════════

function pinElement(el) {
  const roomDiv = $("roomDiv");
  
  if (pinnedElement === el) {
    unpinAll();
    return;
  }
  
  unpinAll();
  pinnedElement = el;
  roomDiv.classList.add("has-pinned");
  el.classList.add("is-pinned");
  
  const allTiles = document.querySelectorAll(".video-tile");
  const localPip = $("localPip");
  
  let miniPips = [];
  allTiles.forEach(tile => {
    if (tile !== el) {
      tile.classList.add("mini-pip");
      miniPips.push(tile);
    }
  });
  
  if (localPip !== el) {
    localPip.classList.add("mini-pip");
    miniPips.push(localPip);
  }
  
  miniPips.forEach((pip, index) => {
    pip.style.right = `calc(12px + ${index} * (var(--pip-w) + 8px))`;
    pip.style.bottom = "110px";
    pip.style.left = "auto";
    pip.style.top = "auto";
  });
}

function unpinAll() {
  const roomDiv = $("roomDiv");
  roomDiv.classList.remove("has-pinned");
  
  document.querySelectorAll(".is-pinned").forEach(el => el.classList.remove("is-pinned"));
  document.querySelectorAll(".mini-pip").forEach(el => {
    el.classList.remove("mini-pip");
    el.style.right = "";
    el.style.bottom = "";
    el.style.left = "";
    el.style.top = "";
  });
  
  pinnedElement = null;
}

function addVideoTile(peerId, stream) {
  if ($("tile-" + peerId)) return;

  const tile = document.createElement("div");
  tile.className = "video-tile";
  tile.id = "tile-" + peerId;

  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  video.className = "remote-video-tile";
  video.srcObject = stream;

  const label = document.createElement("div");
  label.className = "tile-label";
  label.textContent = nameOf(peerId);

  tile.appendChild(video);
  tile.appendChild(label);
  
  // Wire pinning click
  tile.addEventListener("click", () => pinElement(tile));
  
  videoGrid.appendChild(tile);
  updateGrid();
  video.play().catch(() => {
    showToast("Tap anywhere to start sound and video", "bi-volume-up-fill");
    document.addEventListener("click", () => video.play(), { once: true });
  });

  // If a video is pinned, update layouts for the newly joined peer
  if (pinnedElement) {
    pinElement(pinnedElement); 
  }

  peerPlaceholder.classList.add("d-none");
  updateConnectionBadge();
}

function removeVideoTile(peerId) {
  const tile = $("tile-" + peerId);
  if (tile) {
    if (pinnedElement === tile) {
      unpinAll();
    }
    tile.remove();
  }
  updateGrid();
  
  if (pinnedElement) {
    // Re-adjust remaining mini-pips
    pinElement(pinnedElement);
  }

  if (videoGrid.children.length === 0) {
    peerPlaceholder.classList.remove("d-none");
    unpinAll();
  }
  updateConnectionBadge();
}

function updateGrid() {
  videoGrid.dataset.peers = videoGrid.children.length;
}

function updateConnectionBadge() {
  const n = videoGrid.children.length;
  if (n === 0) {
    connBadge.className = "conn-badge conn-waiting";
    connStatus.textContent = "Waiting";
  } else {
    connBadge.className = "conn-badge conn-connected";
    connStatus.textContent = n === 1 ? "Connected" : `${n} peers`;
  }
}

// ═══════════════════════════════════════════════════════════
//  PEER CONNECTION FACTORY
// ═══════════════════════════════════════════════════════════

function createPeerConnection(peerId) {
  if (peers.has(peerId)) return peers.get(peerId);

  const pc = new RTCPeerConnection(iceServers);
  peers.set(peerId, pc);

  // Add all local tracks to this connection (the shared screen replaces the camera)
  if (localStream) {
    localStream.getTracks().forEach(t => {
      const screen = t.kind === "video" && screenStream?.getVideoTracks()[0];
      pc.addTrack(screen || t, localStream);
    });
  }

  // Send ICE candidates addressed to this specific peer
  pc.onicecandidate = e => {
    if (e.candidate) {
      socket.emit("candidate", {
        type: "candidate",
        label: e.candidate.sdpMLineIndex,
        id: e.candidate.sdpMid,
        candidate: e.candidate.candidate,
        room: roomName,
        targetId: peerId
      });
    }
  };

  // Incoming remote stream → create a video tile
  const remote = new MediaStream();
  const showPeer = () => {
    addVideoTile(peerId, remote);
    if (!timerInterval) startTimer();
  };
  pc.ontrack = e => {
    remote.addTrack(e.track);
    showPeer();
  };

  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === "connected") {
      showPeer();
      tuneSenders();
    } else if (pc.iceConnectionState === "failed") {
      showToast(`Couldn't connect to ${nameOf(peerId)}: a network is blocking the direct link`, "bi-exclamation-triangle-fill");
      closePeer(peerId);
    }
  };

  return pc;
}

// Raise the encoder limits; video budget is split because each peer gets its own upload
function tuneSenders() {
  peers.forEach(pc => pc.getSenders().forEach(sender => {
    if (!sender.track) return;
    const params = sender.getParameters();
    if (!params.encodings?.length) return;
    params.encodings[0].maxBitrate = sender.track.kind === "audio" ? 64000 : Math.round(2500000 / peers.size);
    sender.setParameters(params).catch(e => console.warn("Could not tune quality:", e));
  }));
}

function closePeer(peerId) {
  const pc = peers.get(peerId);
  if (pc) {
    pc.close();
    peers.delete(peerId);
  }
  removeVideoTile(peerId);
}

// ═══════════════════════════════════════════════════════════
//  DEVICE ENUMERATION
// ═══════════════════════════════════════════════════════════

async function enumerateDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audios = devices.filter(d => d.kind === "audioinput");
    const videos = devices.filter(d => d.kind === "videoinput");
    const chosen = [audioSelect.value, videoSelect.value];
    audioSelect.innerHTML = audios.map((d, i) =>
      `<option value="${d.deviceId}">${d.label || `Microphone ${i + 1}`}</option>`
    ).join("") || `<option value="">Default Microphone</option>`;
    videoSelect.innerHTML = videos.map((d, i) =>
      `<option value="${d.deviceId}">${d.label || `Camera ${i + 1}`}</option>`
    ).join("") || `<option value="">Default Camera</option>`;
    if (audios.some(d => d.deviceId === chosen[0])) audioSelect.value = chosen[0];
    if (videos.some(d => d.deviceId === chosen[1])) videoSelect.value = chosen[1];
  } catch (err) {
    console.warn("Could not enumerate devices:", err);
  }
}

// ═══════════════════════════════════════════════════════════
//  LOBBY PREVIEW
// ═══════════════════════════════════════════════════════════

async function startPreview() {
  try {
    previewStream = await navigator.mediaDevices.getUserMedia(
      buildConstraints(audioSelect.value, videoSelect.value)
    );
    if (roomName) return stopPreview(); // joined while the camera was still opening
    previewVideo.srcObject = previewStream;
    startPreviewAudioAnalyser(previewStream);
    await enumerateDevices();
  } catch (err) {
    console.warn("Preview failed:", err);
  }
}

function stopPreview() {
  if (previewStream) {
    previewStream.getTracks().forEach(t => t.stop());
    previewStream = null;
  }
  cancelAnimationFrame(previewAnimFrame);
}

const onDeviceChange = kind => () => {
  if (roomName) return switchDevice(kind);
  stopPreview();
  startPreview();
};
audioSelect.addEventListener("change", onDeviceChange("audio"));
videoSelect.addEventListener("change", onDeviceChange("video"));

// Swap the mic or camera mid-call without reconnecting anyone
async function switchDevice(kind) {
  if (!localStream) return;
  const select = kind === "audio" ? audioSelect : videoSelect;
  const old = localStream.getTracks().find(t => t.kind === kind);
  const open = async id => (await navigator.mediaDevices.getUserMedia(
    { [kind]: buildConstraints(id, id)[kind] })).getTracks()[0];

  const oldId = old?.getSettings().deviceId;
  old?.stop(); // many phones can't open a second camera while the first is live
  let track;
  try {
    track = await open(select.value);
  } catch (e) {
    console.warn("Could not switch device:", e);
    showToast("Couldn't use that device", "bi-exclamation-circle");
    track = await open(oldId).catch(() => null);
    if (!track) return;
  }
  track.enabled = kind === "audio" ? micEnabled : camEnabled;
  if (old) localStream.removeTrack(old);
  localStream.addTrack(track);

  // while screen sharing, keep sending the screen (and its sound)
  const screenHasIt = screenStream?.getTracks().some(t => t.kind === kind);
  if (kind === "audio" && originalAudioTrack) originalAudioTrack = track;
  if (!screenHasIt) {
    peers.forEach(pc => {
      const sender = pc.getSenders().find(s => s.track?.kind === kind);
      sender?.replaceTrack(track).catch(e => console.warn("Could not send new device:", e));
    });
  }
  if (!old && peers.size) showToast("Leave and rejoin so others receive this device", "bi-info-circle");
  if (!screenStream) localVideo.srcObject = localStream;
  if (kind === "audio") startCallAudioAnalyser(localStream);
}

$("btnDevices").onclick = () => {
  $("sharePanel").classList.add("d-none");
  if (!$("devicePanel").classList.toggle("d-none")) enumerateDevices(); // picks up newly plugged-in devices
};
$("closeDevices").onclick = () => $("devicePanel").classList.add("d-none");

previewToggleMic.addEventListener("click", () => {
  micEnabled = !micEnabled;
  previewStream?.getAudioTracks().forEach(t => t.enabled = micEnabled);
  previewToggleMic.classList.toggle("muted", !micEnabled);
  previewMicIcon.className = micEnabled ? "bi bi-mic-fill" : "bi bi-mic-mute-fill";
});

previewToggleCam.addEventListener("click", () => {
  camEnabled = !camEnabled;
  previewStream?.getVideoTracks().forEach(t => t.enabled = camEnabled);
  previewToggleCam.classList.toggle("muted", !camEnabled);
  previewCamIcon.className = camEnabled ? "bi bi-camera-video-fill" : "bi bi-camera-video-off-fill";
});

// ═══════════════════════════════════════════════════════════
//  AUDIO ANALYSERS
// ═══════════════════════════════════════════════════════════

function startPreviewAudioAnalyser(stream) {
  cancelAnimationFrame(previewAnimFrame);
  if (previewAudioCtx) previewAudioCtx.close();
  previewAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const src = previewAudioCtx.createMediaStreamSource(stream);
  previewAnalyser = previewAudioCtx.createAnalyser();
  previewAnalyser.fftSize = 256;
  src.connect(previewAnalyser);
  const data = new Uint8Array(previewAnalyser.frequencyBinCount);
  const loop = () => {
    previewAnimFrame = requestAnimationFrame(loop);
    previewAnalyser.getByteFrequencyData(data);
    const vol = data.reduce((a, b) => a + b, 0) / data.length;
    previewAudioRing.classList.toggle("speaking", vol > 10);
  };
  loop();
}

function startCallAudioAnalyser(stream) {
  if (audioContext) audioContext.close();
  audioContext = new (window.AudioContext || window.webkitAudioContext)();
  const src = audioContext.createMediaStreamSource(stream);
  analyser = audioContext.createAnalyser();
  analyser.fftSize = 256;
  src.connect(analyser);
  audioData = new Uint8Array(analyser.frequencyBinCount);

  const ab1 = audioBars.querySelector(".ab1");
  const ab2 = audioBars.querySelector(".ab2");
  const ab3 = audioBars.querySelector(".ab3");

  const loop = () => {
    animFrameId = requestAnimationFrame(loop);
    analyser.getByteFrequencyData(audioData);
    const vol = audioData.reduce((a, b) => a + b, 0) / audioData.length;
    const speaking = vol > 10 && micEnabled;
    audioBars.classList.toggle("visible", speaking);
    localAudioRing.classList.toggle("speaking", speaking);
    if (speaking) {
      ab1.style.height = Math.max(3, (audioData[10] / 255) * 14) + "px";
      ab2.style.height = Math.max(3, (audioData[20] / 255) * 14) + "px";
      ab3.style.height = Math.max(3, (audioData[30] / 255) * 14) + "px";
    }
  };
  loop();
}

// ═══════════════════════════════════════════════════════════
//  AUTO-HIDE CONTROLS
// ═══════════════════════════════════════════════════════════

function showControls() {
  callTopbar.classList.remove("hidden");
  callControls.classList.remove("hidden");
  clearTimeout(controlsHideTimer);
  controlsHideTimer = setTimeout(() => {
    callTopbar.classList.add("hidden");
    callControls.classList.add("hidden");
  }, 3500);
}

document.addEventListener("mousemove", () => {
  if (!roomDiv.classList.contains("d-none")) showControls();
});
document.addEventListener("touchstart", () => {
  if (!roomDiv.classList.contains("d-none")) showControls();
}, { passive: true });

// ═══════════════════════════════════════════════════════════
//  CALL TIMER
// ═══════════════════════════════════════════════════════════

function startTimer() {
  if (timerInterval) return;
  callStartTime = Date.now();
  timerInterval = setInterval(() => {
    const s = Math.floor((Date.now() - callStartTime) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    callTimer.textContent = `${mm}:${ss}`;
  }, 1000);
}

// ═══════════════════════════════════════════════════════════
//  FULLSCREEN
// ═══════════════════════════════════════════════════════════

btnFullscreen.addEventListener("click", () => {
  const icon = $("fullscreenIcon");
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(console.warn);
    icon.className = "bi bi-fullscreen-exit";
  } else {
    document.exitFullscreen();
    icon.className = "bi bi-fullscreen";
  }
});

document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) {
    $("fullscreenIcon").className = "bi bi-fullscreen";
  }
});

// ═══════════════════════════════════════════════════════════
//  FLIP
// ═══════════════════════════════════════════════════════════

btnFlip.addEventListener("click", () => {
  localMirrored = !localMirrored;
  localVideo.style.transform = localMirrored ? "scaleX(-1)" : "scaleX(1)";
});

// ═══════════════════════════════════════════════════════════
//  SCREEN SHARE
// ═══════════════════════════════════════════════════════════

let screenSharing = false;
let screenStream = null;
let originalAudioTrack = null; // Store original audio track to restore later

btnScreenShare.addEventListener("click", async () => {
  if (!screenSharing) {
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 }
        },
        audio: true // Request audio sharing (for YouTube videos, etc.)
      });

      const screenVideoTrack = screenStream.getVideoTracks()[0];
      const screenAudioTrack = screenStream.getAudioTracks()[0];

      // Store original audio track if screen sharing includes audio
      if (screenAudioTrack && localStream) {
        originalAudioTrack = localStream.getAudioTracks()[0];
      }

      peers.forEach((pc, peerId) => {
        const senders = pc.getSenders();

        // Replace video track
        const videoSender = senders.find(s => s.track && s.track.kind === "video");
        if (videoSender && screenVideoTrack) {
          videoSender.replaceTrack(screenVideoTrack);
        }

        // Replace audio track if screen sharing includes audio
        if (screenAudioTrack) {
          const audioSender = senders.find(s => s.track && s.track.kind === "audio");
          if (audioSender) {
            audioSender.replaceTrack(screenAudioTrack);
          } else {
            // If no audio sender exists, add the screen audio track
            pc.addTrack(screenAudioTrack, screenStream);
          }
        }
      });

      localVideo.srcObject = screenStream;
      btnScreenShare.className = "ctrl-btn ctrl-active";
      screenSharing = true;

      // Stop sharing when user clicks "Stop sharing" in browser
      screenVideoTrack.onended = () => {
        stopScreenSharing();
      };

      showToast("Screen sharing started (with audio)", "bi-display");
    } catch (err) {
      console.warn("Screen share cancelled or failed", err);
      if (err.name === "NotAllowedError") return;
      // If audio is denied, try without audio
      try {
        screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 }
          }
        });
        const screenTrack = screenStream.getVideoTracks()[0];

        peers.forEach((pc, peerId) => {
          const senders = pc.getSenders();
          const videoSender = senders.find(s => s.track && s.track.kind === "video");
          if (videoSender) {
            videoSender.replaceTrack(screenTrack);
          }
        });

        localVideo.srcObject = screenStream;
        btnScreenShare.className = "ctrl-btn ctrl-active";
        screenSharing = true;

        screenTrack.onended = () => {
          stopScreenSharing();
        };

        showToast("Screen sharing started (video only)", "bi-display");
      } catch (retryErr) {
        console.warn("Screen share retry failed", retryErr);
      }
    }
  } else {
    stopScreenSharing();
  }
});

function stopScreenSharing() {
  if (screenStream) {
    screenStream.getTracks().forEach(t => t.stop());
    screenStream = null;
  }

  const videoTrack = localStream ? localStream.getVideoTracks()[0] : null;
  const audioTrack = originalAudioTrack || (localStream ? localStream.getAudioTracks()[0] : null);

  peers.forEach((pc, peerId) => {
    const senders = pc.getSenders();

    // Restore video track
    const videoSender = senders.find(s => s.track && s.track.kind === "video");
    if (videoSender && videoTrack) {
      videoSender.replaceTrack(videoTrack);
    }

    // Restore audio track
    if (audioTrack) {
      const audioSender = senders.find(s => s.track && s.track.kind === "audio");
      if (audioSender) {
        audioSender.replaceTrack(audioTrack);
      }
    }
  });

  localVideo.srcObject = localStream;
  btnScreenShare.className = "ctrl-btn ctrl-neutral";
  screenSharing = false;
  originalAudioTrack = null;
  showToast("Screen sharing stopped", "bi-display");
}

// ═══════════════════════════════════════════════════════════
//  MIC / CAM TOGGLE
// ═══════════════════════════════════════════════════════════

function toggleTrack(type) {
  if (!localStream) return;
  const track = type === "video"
    ? localStream.getVideoTracks()[0]
    : localStream.getAudioTracks()[0];
  if (!track) return;

  const enabled = !track.enabled;
  track.enabled = enabled;

  if (type === "audio") {
    micEnabled = enabled;
    btnToggleAudio.className = `ctrl-btn ${enabled ? "ctrl-active" : "ctrl-muted"}`;
    $("audioIcon").className = enabled ? "bi bi-mic-fill" : "bi bi-mic-mute-fill";
    showToast(enabled ? "Microphone on" : "Microphone muted", enabled ? "bi-mic-fill" : "bi-mic-mute-fill");
  } else {
    camEnabled = enabled;
    btnToggleVideo.className = `ctrl-btn ${enabled ? "ctrl-active" : "ctrl-muted"}`;
    $("videoIcon").className = enabled ? "bi bi-camera-video-fill" : "bi bi-camera-video-off-fill";
    showToast(enabled ? "Camera on" : "Camera off", enabled ? "bi-camera-video-fill" : "bi-camera-video-off-fill");
  }
}

btnToggleAudio.addEventListener("click", () => toggleTrack("audio"));
btnToggleVideo.addEventListener("click", () => toggleTrack("video"));

// ═══════════════════════════════════════════════════════════
//  TOAST
// ═══════════════════════════════════════════════════════════

let toastTimer;
function showToast(msg, icon = "bi-info-circle") {
  const t = $("toast");
  $("toastMsg").textContent = msg;
  $("toastIcon").className = `bi ${icon} me-2`;
  t.classList.remove("d-none");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("d-none"), 2500);
}

// ═══════════════════════════════════════════════════════════
//  ACQUIRE STREAM
// ═══════════════════════════════════════════════════════════

async function acquireStream() {
  if (localStream) return; // already acquired
  try {
    localStream = await navigator.mediaDevices.getUserMedia(
      buildConstraints(audioSelect.value, videoSelect.value)
    ).catch(() => navigator.mediaDevices.getUserMedia({ audio: true, video: true }))
     .catch(() => navigator.mediaDevices.getUserMedia({ audio: true }))
     .catch(() => navigator.mediaDevices.getUserMedia({ video: true }));
    localVideo.srcObject = localStream;
    localStream.getAudioTracks().forEach(t => t.enabled = micEnabled);
    localStream.getVideoTracks().forEach(t => t.enabled = camEnabled);
    if (!localStream.getAudioTracks().length) micEnabled = false;
    if (!localStream.getVideoTracks().length) camEnabled = false;
    if (!micEnabled) {
      btnToggleAudio.className = "ctrl-btn ctrl-muted";
      $("audioIcon").className = "bi bi-mic-mute-fill";
    }
    if (!camEnabled) {
      btnToggleVideo.className = "ctrl-btn ctrl-muted";
      $("videoIcon").className = "bi bi-camera-video-off-fill";
    }
    if (localStream.getAudioTracks().length) startCallAudioAnalyser(localStream);
  } catch (e) {
    showToast("Camera/Mic access denied", "bi-exclamation-circle");
    console.error(e);
  }
}

// ═══════════════════════════════════════════════════════════
//  ROOM CODE GENERATION
// ═══════════════════════════════════════════════════════════

function generateRoomCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  return Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

// Create / Join stay greyed out until the room name has 3 characters
function syncRoomButtons() {
  btnCreateRoom.disabled = btnJoinRoom.disabled = roomNameInput.value.trim().length < 3;
}
roomNameInput.addEventListener("input", syncRoomButtons);

$("btnRandom").onclick = () => { roomNameInput.value = generateRoomCode(); syncRoomButtons(); };

// ═══════════════════════════════════════════════════════════
//  JOIN
// ═══════════════════════════════════════════════════════════

async function joinRoom(roomCode) {
  if (!roomCode) { showToast("Please enter a room name", "bi-exclamation-circle"); return; }
  roomName = roomCode.toUpperCase(); // "abc" and "ABC" are the same room
  myName = $("userName").value.trim() || `Guest-${Math.floor(1000 + Math.random() * 9000)}`;
  $("selfLabel").textContent = `${myName} (You)`;
  ctrlRoomName.textContent  = roomName;
  roomLabel.textContent     = roomName;
  const url = encodeURIComponent(meetingUrl(roomName));
  const text = encodeURIComponent(`Join my video call! Room: ${roomName}`);
  $("shareWhatsApp").href = `https://wa.me/?text=${text}%20${url}`;
  $("shareTelegram").href = `https://t.me/share/url?url=${url}&text=${text}`;
  $("shareEmail").href    = `mailto:?subject=${encodeURIComponent("Join my video call on Voceo")}&body=${text}%20${url}`;
  stopPreview();
  $("devicePanel").append(document.querySelector(".device-selectors"));
  divRoomConfig.classList.add("d-none");
  roomDiv.classList.remove("d-none");
  showControls();
  await acquireStream();
  socket.emit("joinRoom", roomName);
}

if (btnConnect) {
  btnConnect.onclick = () => {
    const val = roomNameInput.value.trim();
    joinRoom(val);
  };
}

// Create Room - uses the typed (or shuffled) name
if (btnCreateRoom) {
  btnCreateRoom.onclick = () => {
    const roomCode = roomNameInput.value.trim();
    roomNameInput.value = roomCode;
    joinRoom(roomCode);
    showToast(`Room created: ${roomName}`, "bi-plus-circle-fill");
  };
}

// Join Room - uses entered code to join existing room
if (btnJoinRoom) {
  btnJoinRoom.onclick = () => {
    const val = roomNameInput.value.trim();
    if (!val) { showToast("Please enter a room code to join", "bi-exclamation-circle"); return; }
    joinRoom(val);
  };
}

// Share link functionality
const meetingUrl = room => `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(room)}`;

async function copyMeetingLink(room) {
  const shareUrl = meetingUrl(room);

  // Fallback: Copy to clipboard
  try {
    await navigator.clipboard.writeText(shareUrl);
    showToast("Link copied to clipboard!", "bi-clipboard-check");
  } catch (err) {
    // Fallback for older browsers
    const textArea = document.createElement("textarea");
    textArea.value = shareUrl;
    document.body.appendChild(textArea);
    textArea.select();
    document.execCommand("copy");
    document.body.removeChild(textArea);
    showToast("Link copied to clipboard!", "bi-clipboard-check");
  }
}


if (btnShareCall) {
  btnShareCall.onclick = () => {
    $("devicePanel").classList.add("d-none");
    $("sharePanel").classList.toggle("d-none");
  };
}

$("closeShare").onclick  = () => $("sharePanel").classList.add("d-none");
$("btnCopyCall").onclick = () => copyMeetingLink(roomName);

// Native share sheet (every installed app); only shown where the browser has it
if (navigator.share) {
  $("btnShareMore").classList.remove("d-none");
  $("btnShareMore").onclick = () => navigator.share({
    title: "Join my video call on Voceo",
    text: `Join my video call! Room: ${roomName}`,
    url: meetingUrl(roomName)
  }).catch(err => { if (err.name !== "AbortError") console.warn("Share failed:", err); });
}

// ═══════════════════════════════════════════════════════════
//  SIGNALLING — MESH EVENTS
// ═══════════════════════════════════════════════════════════

// After a dropped socket reconnects, rebuild the room from scratch
on("reconnect", () => {
  if (!roomName || !myId) return; // a first join is already queued by socket.io
  [...peers.keys()].forEach(closePeer);
  socket.emit("joinRoom", roomName);
});

// First person in the room
on("created", async (clientId) => {
  myId = clientId;
  await acquireStream();
  showToast("Room created — waiting for peers", "bi-shield-check");
});

// Subsequent joiners receive their own ID + list of who's already here
on("joined", async (data) => {
  myId = data.myId;
  await acquireStream();

  // The new joiner always initiates offers to every existing peer
  for (const peerId of data.peers) {
    const pc = createPeerConnection(peerId);
    for (const kind of ["audio", "video"]) {
      if (!pc.getSenders().some(s => s.track?.kind === kind)) pc.addTransceiver(kind, { direction: "recvonly" });
    }
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("offer", { type: "offer", name: myName, sdp: offer, room: roomName, targetId: peerId });
    } catch (e) {
      console.error("Error creating offer to", peerId, e);
    }
  }
});

// Existing peer is told a newcomer joined — they wait for that peer's offer
on("peerJoined", (newPeerId) => {
  showToast("A new peer is joining…", "bi-person-plus-fill");
  // The peer connection for newPeerId will be created when we receive their offer
});

// Incoming offer from a peer that just joined
on("offer", async (payload) => {
  const fromId = payload.fromId;
  rememberName(fromId, payload.name);
  const pc = createPeerConnection(fromId);
  try {
    await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit("answer", { type: "answer", name: myName, sdp: answer, room: roomName, targetId: fromId });
  } catch (e) {
    console.error("Error handling offer from", fromId, e);
  }
});

// Incoming answer from a peer we offered to
on("answer", async (payload) => {
  const fromId = payload.fromId;
  const pc = peers.get(fromId);
  rememberName(fromId, payload.name);
  if (pc && pc.signalingState === "have-local-offer") {
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    } catch (e) {
      console.error("Error handling answer from", fromId, e);
    }
  }
});

// ICE candidate from a specific peer
on("candidate", (payload) => {
  const fromId = payload.fromId;
  const pc = peers.get(fromId);
  if (pc) {
    const candidate = new RTCIceCandidate({
      sdpMLineIndex: payload.label,
      candidate: payload.candidate
    });
    pc.addIceCandidate(candidate).catch(e => console.warn("ICE candidate error:", e));
  }
});

// A peer disconnected — close their connection and remove their tile
on("userDisconnected", (peerId) => {
  closePeer(peerId);
  showToast("A peer left the room", "bi-person-dash-fill");
  if (peers.size === 0) {
    clearInterval(timerInterval);
    timerInterval = null;
    callTimer.textContent = "00:00";
  }
});

// Room is full
on("full", () => {
  showToast("Room is full (max 4 people)", "bi-exclamation-triangle-fill");
  setTimeout(() => window.location.reload(), 2500);
});

// ═══════════════════════════════════════════════════════════
//  DRAGGABLE PIP
// ═══════════════════════════════════════════════════════════

(function makeDraggable() {
  const pip = $("localPip");
  let dragging = false, ox, oy;
  let startX = 0, startY = 0;

  pip.addEventListener("mousedown", e => {
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    const r = pip.getBoundingClientRect();
    ox = e.clientX - r.left;
    oy = e.clientY - r.top;
    pip.style.cursor = "grabbing";
    e.preventDefault();
  });

  document.addEventListener("mousemove", e => {
    if (!dragging) return;
    const x = Math.max(0, Math.min(e.clientX - ox, window.innerWidth  - pip.offsetWidth));
    const y = Math.max(0, Math.min(e.clientY - oy, window.innerHeight - pip.offsetHeight));
    pip.style.right  = "auto";
    pip.style.bottom = "auto";
    pip.style.left = `min(${x}px, 100% - ${pip.offsetWidth}px)`; // stays visible when chat narrows the screen
    pip.style.top  = y + "px";
  });

  document.addEventListener("mouseup", e => {
    if (dragging) {
      dragging = false;
      pip.style.cursor = "grab";
      
      const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
      if (dist < 5) {
        pinElement(pip);
      }
    }
  });
})();

// ═══════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════

window.addEventListener("DOMContentLoaded", () => {
  startPreview();
  // Enter presses the visible tab's button (no-op while it is disabled)
  roomNameInput.addEventListener("keydown", e => {
    if (e.key === "Enter") document.querySelector(".tab-pane.active .join-btn").click();
  });
  $("userName").addEventListener("keydown", e => {
    if (e.key === "Enter") document.querySelector(".tab-pane.active .join-btn").click();
  });
  syncRoomButtons(); // browser may restore a typed value on reload
  fetchServerInfo();

  // Tab switching functionality
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabPanes = document.querySelectorAll('.tab-pane');

  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const tabId = btn.getAttribute('data-tab');

      // Remove active class from all tabs and panes
      tabBtns.forEach(b => b.classList.remove('active'));
      tabPanes.forEach(p => p.classList.remove('active'));

      // Add active class to clicked tab and corresponding pane
      btn.classList.add('active');
      $("btnRandom").classList.toggle("d-none", tabId !== "create");
      document.getElementById(`tab-${tabId}`).classList.add('active');
    });
  });

  // Check for room parameter in URL
  const urlParams = new URLSearchParams(window.location.search);
  const roomParam = urlParams.get('room');

  if (roomParam) {
    roomNameInput.value = roomParam;
    syncRoomButtons();
    // Switch to join tab
    const joinTabBtn = document.querySelector('.tab-btn[data-tab="join"]');
    if (joinTabBtn) {
      joinTabBtn.click();
    }
    // No auto-join: the invitee gets a chance to type a name first
  }
});

// ═══════════════════════════════════════════════════════════
//  SERVER INFO
// ═══════════════════════════════════════════════════════════

async function fetchServerInfo() {
  const badge    = document.getElementById("serverBadge");
  const badgeText= document.getElementById("serverBadgeText");
  const chip     = document.getElementById("serverChip");
  const chipText = document.getElementById("serverChipText");

  try {
    const res  = await fetch("/api/server-info");
    const data = await res.json();

    const region  = data.region  || "unknown";
    const service = data.service || window.location.host;
    const port    = data.signalingPort;

    let label = region !== "local"
      ? `${service} · ${region}`
      : `${window.location.hostname}`;

    try {
      const locRes = await fetch("https://ipapi.co/json/");
      const locData = await locRes.json();
      if (locData.city) {
        label = `${locData.city}, ${locData.country_code || locData.country_name}`;
      }
    } catch (e) {
      console.warn("Could not determine physical location:", e);
    }

    // Lobby badge
    badgeText.textContent = label;
    badge.classList.add("online");

    // Call topbar chip
    chipText.textContent = label;
    chip.classList.remove("d-none");

    // Upgrade the IP guess to the device's real location, if the user allows it
    navigator.geolocation?.getCurrentPosition(async ({ coords }) => {
      try {
        // rounded to ~1 km: enough for a place name, without sending the exact spot
        const geo = await (await fetch("https://api.bigdatacloud.net/data/reverse-geocode-client" +
          `?latitude=${coords.latitude.toFixed(2)}&longitude=${coords.longitude.toFixed(2)}&localityLanguage=en`)).json();
        const place = geo.city || geo.locality;
        if (place) badgeText.textContent = chipText.textContent = `${place}, ${geo.countryCode}`;
      } catch (e) {
        console.warn("Could not name the location:", e);
      }
    }, e => console.warn("Location not shared:", e.message));

  } catch {
    if (badge) {
      badge.classList.add("offline");
      document.getElementById("serverBadgeText").textContent = "Server unreachable";
    }
  }
}

// ═══════════════════════════════════════════════════════════
//  CHAT FEATURE
// ═══════════════════════════════════════════════════════════

const chatPanel    = $("chatPanel");
const toggleChat   = $("toggleChat");
const closeChat    = $("closeChat");
const chatInput    = $("chatInput");
const sendChatBtn  = $("sendChatBtn");
const chatMessages = $("chatMessages");
const chatBadge    = $("chatBadge");

toggleChat.addEventListener("click", () => {
  chatOpen = !chatOpen;
  chatPanel.classList.toggle("hidden", !chatOpen);
  roomDiv.classList.toggle("chat-open", chatOpen);
  if (chatOpen) {
    unreadCount = 0;
    chatBadge.textContent = "0";
    chatBadge.classList.add("d-none");
  }
});

closeChat.addEventListener("click", () => {
  chatOpen = false;
  chatPanel.classList.add("hidden");
  roomDiv.classList.remove("chat-open");
});

function sendChatMessage() {
  const text = chatInput.value.trim();
  if (!text) return;
  
  socket.emit("chatMessage", {
    room: roomName,
    name: myName,
    message: text
  });
  
  chatInput.value = "";
}

sendChatBtn.addEventListener("click", sendChatMessage);
chatInput.addEventListener("keydown", e => {
  if (e.key === "Enter") sendChatMessage();
  if (e.key === "Escape") { chatInput.blur(); closeChat.click(); }
});

on("chatMessage", (payload) => {
  if (payload.caption) return showCaption(payload);
  const isMe = payload.fromId === myId;
  const msgEl = document.createElement("div");
  msgEl.className = `chat-msg ${isMe ? "me" : ""}`;
  
  const time = new Date(payload.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  rememberName(payload.fromId, payload.name);
  const sender = isMe ? "You" : nameOf(payload.fromId);
  
  // textContent only: names and messages come from other users
  const el = (cls, content) => {
    const node = document.createElement("div");
    node.className = cls;
    if (content !== undefined) node.textContent = content;
    return node;
  };
  const header = el("chat-msg-header");
  header.append(el("chat-msg-sender", sender), el("chat-msg-time", time));
  msgEl.append(header, el("chat-msg-text", payload.message));

  chatMessages.appendChild(msgEl);
  chatMessages.scrollTop = chatMessages.scrollHeight;

  if (!isMe && !chatOpen) {
    showToast(`${sender}: ${payload.message}`, "bi-chat-dots-fill");
  }

  if (!chatOpen) {
    unreadCount++;
    chatBadge.textContent = unreadCount;
    chatBadge.classList.remove("d-none");
  }
});

// ═══════════════════════════════════════════════════════════
//  LIVE CAPTIONS (off by default)
// ═══════════════════════════════════════════════════════════
// Each person's browser transcribes their own mic, only while their CC is on.

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const btnCaptions = $("btnCaptions");
const captionBox  = $("captions");
let captionsOn = false, recognizer = null, captionTimer;

function showCaption({ fromId, name, message }) {
  if (!captionsOn) return;
  rememberName(fromId, name);
  captionBox.textContent = `${fromId === myId ? "You" : nameOf(fromId)}: ${message}`;
  captionBox.classList.remove("d-none");
  clearTimeout(captionTimer);
  captionTimer = setTimeout(() => captionBox.classList.add("d-none"), 4000);
}

function startRecognition(lang = navigator.language) {
  recognizer = new Recognition();
  recognizer.continuous = true;
  recognizer.lang = lang;
  let failed = false;
  recognizer.onresult = e => {
    const text = e.results[e.results.length - 1][0].transcript.trim();
    if (text && micEnabled) socket.emit("chatMessage", { room: roomName, name: myName, message: text, caption: true });
  };
  recognizer.onerror = e => {
    const reason = {
      "network": "the browser's speech service is unreachable (Brave and some browsers block it)",
      "not-allowed": "microphone or speech permission is blocked",
      "service-not-allowed": "this browser or device has speech recognition turned off",
      "language-not-supported": "your language isn't supported",
      "audio-capture": "no microphone is available to caption"
    }[e.error];
    if (!reason) return; // "no-speech" and "aborted" are normal; onend restarts
    failed = true;
    if (e.error === "language-not-supported" && lang !== "en-US") return startRecognition("en-US");
    // CC stays on, so other people's captions still show
    showToast(`Can't caption your voice: ${reason}`, "bi-exclamation-circle");
  };
  recognizer.onend = () => { // stops by itself after silence
    if (!failed) setTimeout(() => captionsOn && startRecognition(lang), 300);
  };
  recognizer.start();
}

function setCaptions(value) {
  captionsOn = value;
  btnCaptions.className = `ctrl-btn ${value ? "ctrl-active" : "ctrl-neutral"}`;
  btnCaptions.setAttribute("aria-pressed", value);
  if (!value) captionBox.classList.add("d-none");
  recognizer?.abort();
  recognizer = null;
  if (value && Recognition) startRecognition();
}

btnCaptions.addEventListener("click", () => {
  setCaptions(!captionsOn);
  if (captionsOn) showToast(Recognition
    ? "Captions on. Others need CC on to be captioned"
    : "You can read captions, but this browser can't caption your voice", "bi-badge-cc");
});

// ═══════════════════════════════════════════════════════════
//  KEYBOARD SHORTCUTS
// ═══════════════════════════════════════════════════════════

document.addEventListener("keydown", (e) => {
  if (!roomName || e.target.tagName === "INPUT" || e.ctrlKey || e.metaKey || e.altKey) return;

  const k = e.key.toLowerCase();
  if (k === 'm') {
    toggleTrack("audio");
  } else if (k === 'v') {
    toggleTrack("video");
  } else if (k === 'f') {
    $("btnFullscreen").click();
  } else if (k === 'c') {
    $("toggleChat").click();
  } else if (k === 's') {
    if (roomName) {
      btnShareCall.click();
    } else {
      $("btnScreenShare").click();
    }
  } else if (k === 'l') {
    window.location.reload();
  }
});

