// Use the same microphone and transcription endpoint as the composer. This
// stream belongs to the selected chat only and never touches its text draft.
export function dictate({ signal, update, volume, submit, fail }) {
  let stream, recorder, audio, raf, timer, active = true;
  const chunks = [];
  const stop = () => {
    window.cancelAnimationFrame(raf);
    clearTimeout(timer);
    if (recorder?.state === 'recording') recorder.stop();
    stream?.getTracks().forEach(track => track.stop());
    if (audio) { audio.close().catch(() => {}); audio = null; }
  };
  function cancel() {
    active = false;
    stop();
  }
  function error(reason) {
    if (!active) return;
    cancel();
    fail(reason);
  }
  signal.addEventListener('abort', cancel, { once: true });
  async function start() {
    update('Starting microphone…');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!active) { stop(); return; }
      audio = new AudioContext();
      const meter = audio.createAnalyser();
      meter.fftSize = 2048;
      audio.createMediaStreamSource(stream).connect(meter);
      const samples = new Float32Array(meter.fftSize);
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
        .find(mimeType => MediaRecorder.isTypeSupported(mimeType));
      recorder = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
      recorder.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
      recorder.onerror = () => error('Couldn’t record. Type the task instead.');
      let voiced = 0, last = 0, timedOut = false;
      recorder.onstop = async () => {
        stop();
        if (!active) return;
        if (!chunks.length || !voiced) { error('No speech detected. Type the task or try F9 again.'); return; }
        update('Transcribing…');
        try {
          const clip = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          const buffer = await clip.arrayBuffer();
          if (!active) return;
          const result = await window.harbor.whisper.transcribe({ buffer, mimeType: clip.type });
          if (!active) return;
          if (!result?.ok || !result.text?.trim()) return error('Couldn’t transcribe. Type the task instead.');
          active = false;
          submit(result.text, timedOut);
        } catch { error('Couldn’t transcribe. Type the task instead.'); }
      };
      recorder.start();
      update('Listening…');
      function level(now) {
        if (!active || recorder.state !== 'recording') return;
        meter.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const rms = Math.sqrt(sum / samples.length);
        volume(Math.min(1, rms * 9));
        if (rms > 0.011) {
          voiced++;
          last = now;
        }
        if (voiced >= 5 && now - last > 2500) { stop(); return; }
        raf = window.requestAnimationFrame(level);
      }
      raf = window.requestAnimationFrame(level);
      timer = setTimeout(() => { timedOut = true; stop(); }, 45000);
      await audio.resume();
    } catch { error('Microphone unavailable. Type the task instead.'); }
  }
  start();
  return { finish: () => { if (recorder?.state === 'recording') stop(); } };
}
