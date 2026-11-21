import gc
import json
import os
import re
import sys
import traceback
import wave

import numpy as np

# JSON lines in and out are UTF-8. On Windows the pipes otherwise use the
# console code page, which mangles Ukrainian text (prompt in, transcript out).
sys.stdin.reconfigure(encoding='utf-8')
sys.stdout.reconfigure(encoding='utf-8')
import torch
import whisper

if torch.cuda.is_available():
    # Fixed-shape Whisper kernels: let cuDNN pick the fastest algorithms once.
    torch.backends.cudnn.benchmark = True


# "auto" -> the best model this machine runs fast (see src/core/whisper-models.js)
AUTO_GPU_MODEL = 'turbo'
AUTO_CPU_MODEL = 'small'
AUTO_TURBO_MIN_VRAM_GB = 5
LANGUAGE_ALIASES = {'ua': 'uk', 'uk-ua': 'uk', 'ukr': 'uk', 'ukrainian': 'uk', 'detect': 'auto'}

model = None
model_name = None
model_dir = None
model_device = None
model_key = None      # (setting, dir, device setting) the loaded model answers
fallback_note = None  # why the GPU was not used, reported with every result


def vram_gb():
    if not torch.cuda.is_available():
        return 0.0
    return torch.cuda.get_device_properties(0).total_memory / 2 ** 30


def send(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def unload_model():
    global model, model_name, model_dir, model_device, model_key
    model = None
    model_name = None
    model_dir = None
    model_device = None
    model_key = None
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def resolve_name(setting, device):
    if setting != 'auto':
        return setting
    if device == 'cuda' and vram_gb() >= AUTO_TURBO_MIN_VRAM_GB:
        return AUTO_GPU_MODEL
    return AUTO_CPU_MODEL


def load_weights(name, device, directory):
    """Load a downloaded model straight from its file.

    whisper.load_model(name) re-hashes the whole checkpoint on every load
    (~2.5 s for turbo); the file was verified when it was downloaded. Missing
    or damaged files go through load_model(name), which (re)downloads them.
    """
    url = whisper._MODELS.get(name)
    if url and directory:
        path = os.path.join(directory, os.path.basename(url))
        if os.path.isfile(path):
            try:
                return whisper.load_model(path, device=device)
            except Exception:  # truncated download and the like
                pass
    return whisper.load_model(name, device=device, download_root=directory)


def warm_gpu(loaded):
    # The first GPU pass compiles kernels and tunes cuDNN (~1.5 s).
    # Pay it here, while the user is still speaking, not on phrase one.
    loaded.transcribe(np.zeros(whisper.audio.SAMPLE_RATE, dtype=np.float32),
                      language='en', fp16=True, temperature=0, verbose=None)


def ensure_model(request):
    global model, model_name, model_dir, model_device, model_key, fallback_note
    requested_dir = request.get('model_dir') or None
    device_setting = str(request.get('device') or 'auto').strip().lower()
    setting = str(request.get('model') or 'auto').strip().lower()
    key = (setting, requested_dir, device_setting)
    if model is not None and model_key == key:
        return model, model_device

    unload_model()
    fallback_note = None
    device = device_setting if device_setting in ('cuda', 'cpu') else ('cuda' if torch.cuda.is_available() else 'cpu')
    if device == 'cuda' and not torch.cuda.is_available():
        device = 'cpu'
        fallback_note = 'no_cuda'

    name = resolve_name(setting, device)
    try:
        loaded = load_weights(name, device, requested_dir)
        if device == 'cuda':
            warm_gpu(loaded)
    except torch.cuda.OutOfMemoryError:
        # Not enough free video memory (a game, another app): run on the CPU
        # instead of failing every phrase.
        loaded = None
        gc.collect()
        torch.cuda.empty_cache()
        device = 'cpu'
        fallback_note = 'gpu_out_of_memory'
        name = resolve_name(setting, device)
        loaded = load_weights(name, device, requested_dir)

    model = loaded
    model_name = name
    model_dir = requested_dir
    model_device = device
    model_key = key
    return model, device


def load_audio_input(audio_path):
    """Read the app's PCM WAV directly so ffmpeg is not required for recording."""
    if not str(audio_path).lower().endswith('.wav'):
        return audio_path

    try:
        with wave.open(audio_path, 'rb') as wav_file:
            channels = wav_file.getnchannels()
            sample_width = wav_file.getsampwidth()
            sample_rate = wav_file.getframerate()
            frames = wav_file.readframes(wav_file.getnframes())

        if sample_width != 2:
            return audio_path

        samples = np.frombuffer(frames, dtype='<i2').astype(np.float32)
        if channels > 1:
            samples = samples.reshape(-1, channels).mean(axis=1)
        samples /= 32768.0

        if sample_rate != whisper.audio.SAMPLE_RATE and samples.size:
            output_size = max(1, round(samples.size * whisper.audio.SAMPLE_RATE / sample_rate))
            source_positions = np.arange(samples.size, dtype=np.float64)
            target_positions = np.linspace(0, samples.size - 1, output_size)
            samples = np.interp(target_positions, source_positions, samples).astype(np.float32)

        return samples
    except (OSError, EOFError, wave.Error, ValueError):
        # Non-PCM or malformed WAV files can still use Whisper's normal
        # filename loader when ffmpeg is available on the host.
        return audio_path


def normalize_text(text):
    return re.sub(r'[\W_]+', ' ', str(text or '').lower(), flags=re.UNICODE).strip()


def clean_segments(result, initial_prompt):
    """Joins Whisper segments, dropping the usual hallucinations: silence
    ("no speech" and unsure), repetition loops and echoes of the prompt."""
    segments = result.get('segments') or []
    if not segments:
        return (result.get('text') or '').strip()
    prompt = normalize_text(initial_prompt)
    kept = []
    for seg in segments:
        text = (seg.get('text') or '').strip()
        norm = normalize_text(text)
        if not norm:
            continue
        if seg.get('no_speech_prob', 0) > 0.6 and seg.get('avg_logprob', 0) < -1.0:
            continue
        if seg.get('compression_ratio', 0) > 2.4:
            continue
        if prompt and len(norm) >= 12 and norm in prompt:
            continue
        if kept and normalize_text(kept[-1]) == norm:
            continue
        kept.append(text)
    return ' '.join(kept).strip()


def transcribe(request):
    loaded_model, device = ensure_model(request)
    language = str(request.get('language') or '').strip().lower() or None
    language = LANGUAGE_ALIASES.get(language, language)
    if language == 'auto':
        language = None

    initial_prompt = request.get('initial_prompt') or None
    result = loaded_model.transcribe(
        load_audio_input(request['audio_path']),
        language=language,
        task='transcribe',
        fp16=device == 'cuda',
        verbose=None,
        # Greedy first; a segment that loops (compression ratio) or is unsure
        # (log prob) is decoded again with a little randomness instead of
        # repeating the prompt over and over.
        temperature=(0.0, 0.2, 0.4, 0.6),
        compression_ratio_threshold=2.4,
        logprob_threshold=-1.0,
        no_speech_threshold=0.6,
        condition_on_previous_text=False,
        initial_prompt=initial_prompt,
    )
    return {
        'text': clean_segments(result, initial_prompt),
        'language': result.get('language'),
        'device': device,
        'model': model_name,
        'fallback': fallback_note,
        'cuda_available': torch.cuda.is_available(),
        'gpu': torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
    }


send({
    'event': 'ready',
    'pid': os.getpid(),
    'torch': torch.__version__,
    'cuda_available': torch.cuda.is_available(),
    'torch_cuda': torch.version.cuda,
    'gpu': torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
    'vram_gb': round(vram_gb(), 1),
})

for raw_line in sys.stdin:
    raw_line = raw_line.strip()
    if not raw_line:
        continue

    request_id = None
    try:
        request = json.loads(raw_line)
        request_id = request.get('id')
        action = request.get('action')

        if action == 'transcribe':
            send({'id': request_id, 'ok': True, **transcribe(request)})
        elif action == 'warmup':
            _, device = ensure_model(request)
            send({
                'id': request_id,
                'ok': True,
                'warmed': True,
                'device': device,
                'model': model_name,
                'fallback': fallback_note,
                'cuda_available': torch.cuda.is_available(),
                'gpu': torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
            })
        elif action == 'unload':
            unload_model()
            send({'id': request_id, 'ok': True, 'unloaded': True})
        elif action == 'shutdown':
            unload_model()
            send({'id': request_id, 'ok': True, 'shutdown': True})
            break
        else:
            raise ValueError(f'Unsupported worker action: {action}')
    except Exception as error:
        send({
            'id': request_id,
            'ok': False,
            'error': str(error),
            'traceback': traceback.format_exc(),
        })
