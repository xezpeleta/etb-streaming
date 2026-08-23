const SOURCES = {
  etb1on: {
    label: "ETB1 ON",
    url: "https://etbon-hls-proxy.xezpeleta.workers.dev/etb1.m3u8"
  },
  "etb1on-tdt": {
    label: "ETB1 ON TDT",
    url:
      "https://etbon-hls-proxy.xezpeleta.workers.dev/proxy?url=https%3A%2F%2Fcdn1.etbon.eus%2Fetb1on%2Findex.m3u8"
  }
};

const video = document.getElementById("video");
const statusEl = document.getElementById("status");
const sourceButtons = Array.from(document.querySelectorAll(".source-btn"));
const castButton = document.getElementById("castButton");

let hls;
let currentSource = resolveInitialSource();
let castInitialized = false;
let castUnavailable = false;

boot();

function boot() {
  wireSourceButtons();
  selectSource(currentSource, false);
  setupStatusEvents();
  setupCast();
}

function loadLocalStream(sourceId) {
  const source = SOURCES[sourceId];
  if (!source) return;

  if (hls) {
    hls.destroy();
    hls = null;
  }

  video.pause();
  video.removeAttribute("src");
  video.load();

  if (window.Hls && window.Hls.isSupported()) {
    hls = new window.Hls({
      liveSyncDurationCount: 3,
      maxLiveSyncPlaybackRate: 1.05,
      lowLatencyMode: false
    });
    hls.loadSource(source.url);
    hls.attachMedia(video);
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
      setStatus(`${source.label} prest. Erreproduzitzen...`, "ok");
      video.play().catch(() => {
        setStatus("Egin klik erreproduzitzeko", "warn");
      });
    });
    hls.on(window.Hls.Events.ERROR, (_event, data) => {
      if (data?.fatal) {
        setStatus("Seinalea berriz konektatzen...", "warn");
        try {
          hls.startLoad();
        } catch {
          setTimeout(loadLocalStream, 1200);
        }
      }
    });
    return;
  }

  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = source.url;
    video.play().catch(() => {
      setStatus("Egin klik erreproduzitzeko", "warn");
    });
    return;
  }

  setStatus("Nabigatzaile honek ez du HLS onartzen", "warn");
}

function setupStatusEvents() {
  video.addEventListener("playing", () => setStatus("Zuzenean", "ok"));
  video.addEventListener("waiting", () => setStatus("Buffering...", "warn"));
  video.addEventListener("stalled", () => setStatus("Konexio motela", "warn"));
}

function wireSourceButtons() {
  sourceButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const sourceId = btn.dataset.source;
      if (!sourceId || sourceId === currentSource) return;
      selectSource(sourceId, true);
    });
  });
}

function selectSource(sourceId, updateUrl) {
  const source = SOURCES[sourceId];
  if (!source) return;

  currentSource = sourceId;
  sourceButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.source === sourceId);
  });

  if (updateUrl) {
    const url = new URL(window.location.href);
    url.searchParams.set("source", sourceId);
    window.history.replaceState({}, "", url);
  }

  loadLocalStream(sourceId);

  if (window.cast?.framework) {
    const castContext = window.cast.framework.CastContext.getInstance();
    if (castContext.getCurrentSession()) {
      castCurrentSource();
    }
  }
}

function resolveInitialSource() {
  const fromQuery = new URLSearchParams(window.location.search).get("source");
  if (fromQuery && SOURCES[fromQuery]) return fromQuery;
  return "etb1on";
}

function setupCast() {
  castButton.addEventListener("click", () => {
    if (castInitialized) {
      window.cast.framework.CastContext.getInstance().requestSession();
    } else if (castUnavailable) {
      setStatus("Chromecast ez dago erabilgarri (adblokeatzailea?)", "warn");
    } else {
      setStatus("Chromecast kargatzen...", "warn");
    }
  });

  const init = () => {
    if (castInitialized || !window.cast?.framework || !window.chrome?.cast) {
      return;
    }

    castInitialized = true;
    const castContext = window.cast.framework.CastContext.getInstance();
    castContext.setOptions({
      receiverApplicationId:
        window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
      autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED
    });

    castContext.addEventListener(
      window.cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
      (event) => {
        const SessionState = window.cast.framework.SessionState;
        if (event.sessionState === SessionState.SESSION_STARTED) {
          castButton.classList.add("connected");
          castCurrentSource();
        } else if (event.sessionState === SessionState.SESSION_ENDED) {
          castButton.classList.remove("connected");
        }
      }
    );
  };

  if (window.cast?.framework && window.chrome?.cast) {
    init();
    return;
  }

  window.__onGCastApiAvailable = (available) => {
    if (available) {
      init();
    } else {
      castUnavailable = true;
      castButton.title = "Chromecast ez dago erabilgarri nabigatzaile honetan";
    }
  };

  // If the SDK is blocked (ad blocker) or never loads, flag it so clicks
  // give useful feedback instead of silently doing nothing.
  setTimeout(() => {
    if (!castInitialized) {
      castUnavailable = true;
      castButton.title = "Chromecast ez dago erabilgarri (adblokeatzailea?)";
    }
  }, 4000);
}

function castCurrentSource() {
  const source = SOURCES[currentSource];
  if (!source) return;

  const castContext = window.cast.framework.CastContext.getInstance();
  const session = castContext.getCurrentSession();
  if (!session) return;

  const mediaInfo = new window.chrome.cast.media.MediaInfo(
    source.url,
    "application/x-mpegURL"
  );
  mediaInfo.streamType = window.chrome.cast.media.StreamType.LIVE;
  mediaInfo.metadata = new window.chrome.cast.media.GenericMediaMetadata();
  mediaInfo.metadata.title = source.label;

  const request = new window.chrome.cast.media.LoadRequest(mediaInfo);
  request.autoplay = true;

  session
    .loadMedia(request)
    .then(() => setStatus("Chromecast konektatuta", "ok"))
    .catch(() => setStatus("Chromecast errorea", "warn"));
}

function setStatus(message, level = "") {
  statusEl.textContent = message;
  statusEl.className = `status ${level}`.trim();
}
