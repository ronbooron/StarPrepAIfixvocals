// api/clone-voice.js — Voice cloning with 2-tier fallback (v72 — HF PRO + Replicate)
// 
// Tier 1: Seed-VC via HuggingFace PRO (zero-shot, uses YOUR voice, 8× quota + priority)
// Tier 2: Replicate RVC fallback with gender-matched preset voice (reliable but generic)
//
// v72 FIXES:
//   - Reduced diffusion_steps from 25 → 10 (space default, prevents GPU OOM/timeout)
//   - Fixed song trimming: only safe-trim WAV, never byte-slice compressed audio
//   - Improved SSE parsing to skip streaming entries and find WAV output
//   - Increased reference audio limit to 500KB for better voice quality
//   - inference_cfg_rate and similarity_cfg_rate use space defaults (0.7)
//
// Keys: HF_TOKEN (REQUIRED for PRO benefits and best results)
//       REPLICATE_API_TOKEN (required for Tier 2 fallback)

// ── Seed-VC HuggingFace spaces to try (in order) ──
// v72: Updated based on live testing — mmwmm confirmed working end-to-end
var SEED_VC_SPACES = [
  'https://mmwmm-seed-vc.hf.space',              // v72: CONFIRMED working end-to-end
  'https://niaodtianatng-seed-vc.hf.space',      // v63: alive and processing
  'https://plachta-seed-vc.hf.space',             // v72: confirmed alive (HTTP 200), re-promoted
  'https://khavailed1-seed-vc.hf.space',
  'https://uniaff-seed-vc.hf.space',
  'https://soiz1-seed-vc.hf.space',
];

module.exports = async function handler(req, res) {
  // v27: Ultra-early log — if this doesn't appear, function isn't deployed
  console.log('🔔 clone-voice function invoked:', req.method);
  
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  
  // v27: GET health check — visit /api/clone-voice in browser to test
  if (req.method === 'GET') {
    return res.status(200).json({ 
      status: 'ok', 
      version: 'v72-TWO-TIER',
      method: 'seed-vc-hf-pro + replicate-fallback',
      hfToken: process.env.HF_TOKEN ? 'SET (PRO benefits active)' : 'NOT SET',
      replicateToken: process.env.REPLICATE_API_TOKEN ? 'SET' : 'NOT SET'
    });
  }
  
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    console.log('🔔 Parsing body...');
    var body = req.body || {};
    console.log('🔔 Body keys:', Object.keys(body).join(', '));
    var songUrl = body.songUrl;
    var songBase64 = body.songBase64;
    var songBase64Type = body.songBase64Type || 'audio/wav';
    var voiceModelUrl = body.voiceModelUrl;
    var voiceSampleUrl = body.voiceSampleUrl;
    var referenceAudioBase64 = body.referenceAudioBase64;
    var referenceAudioType = body.referenceAudioType || 'audio/wav';
    var pitchShift = body.pitchShift || 0;
    var gender = body.gender || 'female';

    console.log('══════════════════════════════════════');
    console.log('🎤 VOICE CLONE REQUEST (v72 — TWO-TIER: Seed-VC PRO + Replicate)');
    console.log('   Song URL:', songUrl ? songUrl.substring(0, 80) : 'NONE');
    console.log('   Song base64:', songBase64 ? Math.round(songBase64.length / 1024) + ' KB' : 'NONE');
    console.log('   Trained model:', voiceModelUrl ? voiceModelUrl.substring(0, 80) : 'NONE');
    console.log('   Voice sample URL:', voiceSampleUrl ? voiceSampleUrl.substring(0, 80) : 'NONE');
    console.log('   Reference base64:', referenceAudioBase64 ? Math.round(referenceAudioBase64.length / 1024) + ' KB' : 'NONE');
    console.log('   Reference type:', referenceAudioType);
    console.log('   Gender:', gender, '| Pitch:', pitchShift);
    console.log('   REPLICATE_API_TOKEN:', process.env.REPLICATE_API_TOKEN ? 'SET (' + process.env.REPLICATE_API_TOKEN.substring(0, 8) + '...)' : 'NOT SET');
    console.log('══════════════════════════════════════');

    if (!songUrl && !songBase64) return res.status(400).json({ error: 'songUrl or songBase64 required' });

    var REP = process.env.REPLICATE_API_TOKEN;
    var HF = process.env.HF_TOKEN;

    // ══════════════════════════════════════════════════
    // TIER 1: Seed-VC via HuggingFace PRO (zero-shot, uses YOUR voice)
    // With HF_TOKEN auth for 8× quota + highest priority
    // ══════════════════════════════════════════════════
    console.log('🎵 TIER 1: Trying Seed-VC (zero-shot, uses your voice)...');
    console.log('   HF_TOKEN:', HF ? 'SET (PRO benefits active)' : 'NOT SET (no priority)');
    
    var seedResult = await trySeedVCMultiSpace(
      songUrl, 
      voiceSampleUrl, 
      referenceAudioBase64, 
      referenceAudioType, 
      gender, 
      pitchShift,
      songBase64,
      songBase64Type
    );
    
    if (seedResult) {
      console.log('✅ TIER 1 SUCCESS — Voice cloned with YOUR voice! 🎤');
      return ok(res, seedResult, 'seed-vc-hf', 'Voice cloned with your voice! 🎤');
    }
    
    console.log('⚠️ TIER 1 FAILED — All Seed-VC spaces failed or timed out');

    // ══════════════════════════════════════════════════
    // TIER 2: Replicate RVC fallback (reliable, uses PRESET voice)
    // Only runs if Seed-VC fails
    // ══════════════════════════════════════════════════
    if (!REP) {
      console.log('❌ No REPLICATE_API_TOKEN — cannot fallback to Tier 2');
      return res.status(503).json({
        success: false,
        error: 'Voice cloning failed. Seed-VC timed out and no Replicate fallback configured.',
        method: 'none',
      });
    }

    console.log('🔄 TIER 2: Falling back to Replicate RVC (preset voice)...');

    // v69 FIX: Upload songBase64 to get URL if needed
    var replicateSongUrl = songUrl;
    
    if (!replicateSongUrl && songBase64) {
      console.log('📤 No songUrl — uploading songBase64 to get URL for Replicate...');
      try {
        var uploadResp = await fetch(process.env.VERCEL_URL ? 'https://' + process.env.VERCEL_URL + '/api/upload-audio' : 'http://localhost:3000/api/upload-audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: songBase64,
            fileName: 'vocals-for-cloning.wav',
            contentType: songBase64Type,
            forceHosted: true,
          }),
        });
        if (uploadResp.ok) {
          var uploadResult = await uploadResp.json();
          replicateSongUrl = uploadResult.url;
          console.log('✅ Uploaded vocals for Replicate:', replicateSongUrl ? replicateSongUrl.substring(0, 80) : 'null');
        } else {
          console.log('⚠️ Upload failed:', uploadResp.status);
        }
      } catch (uploadErr) {
        console.log('⚠️ Upload error:', uploadErr.message);
      }
    }

    if (!replicateSongUrl) {
      console.log('❌ No song URL for Replicate (neither songUrl nor songBase64 upload worked)');
      return res.status(503).json({
        success: false,
        error: 'Voice cloning failed. Could not prepare audio for Replicate fallback.',
        method: 'none',
      });
    }

    var presetModel = pickGenderPreset(gender);
    console.log('🎤 TIER 2: Replicate RVC with preset:', presetModel);
    var rvcResult = await tryReplicateRVC(replicateSongUrl, pitchShift, REP, { rvc_model: presetModel });
    
    if (rvcResult) {
      console.log('✅ TIER 2 SUCCESS — Voice cloned with preset voice');
      return ok(res, rvcResult, 'replicate-rvc-fallback', 'Voice cloned with preset voice (Seed-VC unavailable)');
    }
    
    console.log('❌ TIER 2 FAILED — Replicate also failed');

    // ══════════════════════════════════════════════════
    // BOTH TIERS FAILED
    // ══════════════════════════════════════════════════
    console.log('❌ VOICE CLONING COMPLETELY FAILED — Both Seed-VC and Replicate failed');
    return res.status(503).json({
      success: false,
      error: 'Voice cloning failed on all methods. Please try again.',
      method: 'none',
    });

  } catch (error) {
    console.error('❌ clone-voice error:', error);
    return res.status(500).json({
      success: false,
      error: 'Voice cloning error: ' + error.message,
      method: 'error',
    });
  }
};

// Increase body size limit for base64 audio
module.exports.config = { api: { bodyParser: { sizeLimit: '25mb' } } };

// ── Response helper ──
function ok(res, url, method, note) {
  return res.status(200).json({
    success: true,
    clonedAudioUrl: url,
    audioUrl: url,
    method: method || 'unknown',
    note: note || undefined,
  });
}

// ── Pick a gender-appropriate RVC preset ──
function pickGenderPreset(gender) {
  var g = (gender || '').toLowerCase();
  if (g === 'm' || g === 'male') return 'OG';
  return 'Ariana Grande';
}

function sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

// ── Detect actual audio MIME type from buffer magic bytes ──
function detectAudioMime(buffer) {
  if (!buffer || buffer.length < 12) return 'audio/wav';
  // RIFF....WAVE = WAV
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46) {
    return 'audio/wav';
  }
  // 1a 45 df a3 = webm/matroska
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return 'audio/webm';
  }
  // OggS = ogg
  if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) {
    return 'audio/ogg';
  }
  // ID3 or ff fb = mp3
  if ((buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) ||
      (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) {
    return 'audio/mpeg';
  }
  // fLaC = flac
  if (buffer[0] === 0x66 && buffer[1] === 0x4c && buffer[2] === 0x61 && buffer[3] === 0x43) {
    return 'audio/flac';
  }
  return 'audio/wav'; // default assumption
}

// ── Get file extension from MIME ──
function mimeToExt(mime) {
  var map = {
    'audio/wav': 'wav',
    'audio/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/flac': 'flac',
  };
  return map[mime] || 'wav';
}

// ── Get HF auth headers ──
function getHFHeaders() {
  var headers = {};
  var token = process.env.HF_TOKEN;
  if (token) {
    headers['Authorization'] = 'Bearer ' + token;
  }
  return headers;
}

// ══════════════════════════════════════════════════
// Replicate RVC — supports both CUSTOM and preset models
// ══════════════════════════════════════════════════
async function tryReplicateRVC(songUrl, pitchShift, apiToken, modelConfig) {
  try {
    // v34: RVC API expects enum: "no-change", "male-to-female", "female-to-male"
    var pitchVal = parseInt(pitchShift) || 0;
    var pitchEnum = pitchVal < 0 ? 'female-to-male' : pitchVal > 0 ? 'male-to-female' : 'no-change';
    
    var input = {
      song_input: songUrl,
      pitch_change: pitchEnum,
      index_rate: 0.35,
      filter_radius: 5,
      rms_mix_rate: 0.5,
      protect: 0.5,
    };
    Object.assign(input, modelConfig);

    console.log('   RVC config:', JSON.stringify({
      rvc_model: input.rvc_model,
      pitch_change: input.pitch_change,
      has_custom_url: !!input.custom_rvc_model_download_url,
      custom_name: input.custom_rvc_model_download_name || 'N/A',
      model_url_preview: input.custom_rvc_model_download_url ? input.custom_rvc_model_download_url.substring(0, 80) : 'N/A',
    }));

    var r = await fetch('https://api.replicate.com/v1/predictions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiToken,
        'Content-Type': 'application/json',
        Prefer: 'wait=55',
      },
      body: JSON.stringify({ version: '6210c247da7f3e0d5f1d4ee10f90da1e0ad14c6ab0d8607c18e2842e9c38073a', input: input }),
    });

    if (!r.ok) {
      var errText = await r.text();
      console.log('   ❌ RVC HTTP', r.status, errText.substring(0, 200));
      return null;
    }

    var pred = await r.json();

    if (pred.output) {
      return Array.isArray(pred.output) ? pred.output[0] : pred.output;
    }

    if (pred.id && pred.status !== 'failed') {
      console.log('   ⏳ RVC processing:', pred.id);
      // v31: Poll up to 15 times × 10s = 150s (plus initial 55s wait = ~205s total, within 300s Vercel limit)
      for (var i = 0; i < 15; i++) {
        await sleep(10000);
        var sr = await fetch('https://api.replicate.com/v1/predictions/' + pred.id, {
          headers: { Authorization: 'Bearer ' + apiToken },
        });
        if (!sr.ok) continue;
        var s = await sr.json();
        if (s.status === 'succeeded' && s.output) {
          return Array.isArray(s.output) ? s.output[0] : s.output;
        }
        if (s.status === 'failed') {
          console.log('   ❌ RVC failed:', s.error);
          return null;
        }
      }
    }

    if (pred.status === 'failed') {
      console.log('   ❌ RVC failed:', pred.error);
    }

    return null;
  } catch (e) {
    console.log('   ❌ RVC exception:', e.message);
    return null;
  }
}

// ══════════════════════════════════════════════════
// Seed-VC — TRY MULTIPLE SPACES with fallback
// FIXED v12: Proper MIME detection + HF auth
// ══════════════════════════════════════════════════
async function trySeedVCMultiSpace(songUrl, voiceSampleUrl, referenceAudioBase64, referenceAudioType, gender, pitchShift, songBase64, songBase64Type) {
  var songBuffer = null;
  var refBuffer = null;
  var refMime = 'audio/wav';

  try {
    // v64: Use base64 vocals if provided (bypasses broken Uploadcare URLs)
    if (songBase64) {
      console.log('   🎵 Using base64 vocals directly (no download needed)');
      var b64clean = songBase64.replace(/^data:audio\/[a-zA-Z0-9.+-]+;base64,/, '');
      songBuffer = Buffer.from(b64clean, 'base64');
      console.log('   ✅ Song from base64:', songBuffer.length, 'bytes');
    } else if (songUrl) {
      // Download the song
      console.log('   📥 Downloading AI song...');
      var songResp = await fetch(songUrl, { signal: AbortSignal.timeout(30000) });
      if (!songResp.ok) {
        console.log('   ❌ Failed to download song:', songResp.status);
        return null;
      }
      songBuffer = Buffer.from(await songResp.arrayBuffer());
      console.log('   ✅ Song downloaded:', songBuffer.length, 'bytes');
    } else {
      console.log('   ❌ No song URL or base64 provided');
      return null;
    }

    // v58: Sanity check — a real vocal track should be at least 50KB
    if (songBuffer.length < 50000) {
      console.log('   ⚠️ Song too small (' + songBuffer.length + ' bytes) — likely a bad URL or error page');
      console.log('   ⚠️ First 200 bytes:', songBuffer.slice(0, 200).toString('utf8').substring(0, 200));
      return null;
    }

    // v46: No song trimming — send full track to Seed-VC
    // The old 512KB/2MB limits were cutting songs in half, causing voice to disappear midway
    // v72: Only trim WAV files safely (by fixing headers). Never byte-slice compressed formats
    //       as it corrupts the stream. For MP3/OGG/FLAC just send as-is — Seed-VC handles it.
    var songMimeCheck = detectAudioMime(songBuffer);
    var MAX_SONG_BYTES = 1500000; // 1.5MB — generous for ~45sec of compressed audio
    if (songBuffer.length > MAX_SONG_BYTES && songMimeCheck === 'audio/wav') {
      console.log('   ⚠️ WAV song is ' + Math.round(songBuffer.length/1024) + ' KB — trimming to ' + Math.round(MAX_SONG_BYTES/1024) + ' KB');
      var trimmedSong = songBuffer.slice(0, MAX_SONG_BYTES);
      var songDataSize = MAX_SONG_BYTES - 44;
      var songRiffSize = MAX_SONG_BYTES - 8;
      trimmedSong[4] = songRiffSize & 0xFF;
      trimmedSong[5] = (songRiffSize >> 8) & 0xFF;
      trimmedSong[6] = (songRiffSize >> 16) & 0xFF;
      trimmedSong[7] = (songRiffSize >> 24) & 0xFF;
      trimmedSong[40] = songDataSize & 0xFF;
      trimmedSong[41] = (songDataSize >> 8) & 0xFF;
      trimmedSong[42] = (songDataSize >> 16) & 0xFF;
      trimmedSong[43] = (songDataSize >> 24) & 0xFF;
      songBuffer = trimmedSong;
    } else if (songBuffer.length > 2000000) {
      console.log('   ⚠️ Compressed song is ' + Math.round(songBuffer.length/1024) + ' KB — sending full (not safe to byte-trim compressed audio)');
    }
    console.log('   ✅ Song ready:', songBuffer.length, 'bytes (' + Math.round(songBuffer.length/1024) + ' KB)');

    // ═══════════════════════════════════════════════
    // Get reference audio — PREFER BASE64
    // v12: Detect actual format from magic bytes
    // ═══════════════════════════════════════════════
    if (referenceAudioBase64) {
      console.log('   🎙️ Using base64 reference audio (preferred path)...');
      var b64 = referenceAudioBase64.replace(/^data:audio\/[a-zA-Z0-9.+-]+;base64,/, '');
      refBuffer = Buffer.from(b64, 'base64');
      // Detect actual format from magic bytes (don't trust the label!)
      refMime = detectAudioMime(refBuffer);
      console.log('   ✅ Reference from base64:', refBuffer.length, 'bytes | Detected format:', refMime);
      
      if (refMime === 'audio/webm') {
        console.log('   ⚠️ WARNING: Reference is webm — Seed-VC works best with WAV');
      }
    } else if (voiceSampleUrl && voiceSampleUrl.startsWith('data:')) {
      console.log('   🎙️ Extracting audio from data: URL...');
      var b64Match = voiceSampleUrl.match(/^data:[^;]+;base64,(.+)$/);
      if (b64Match) {
        refBuffer = Buffer.from(b64Match[1], 'base64');
        refMime = detectAudioMime(refBuffer);
      }
    } else if (voiceSampleUrl && !voiceSampleUrl.startsWith('preset:') && !voiceSampleUrl.startsWith('blob:')) {
      console.log('   🎙️ Downloading reference audio from URL (fallback)...');
      var fetchHeaders = {};
      if (voiceSampleUrl.includes('api.replicate.com')) {
        var repToken = process.env.REPLICATE_API_TOKEN;
        if (repToken) {
          fetchHeaders['Authorization'] = 'Bearer ' + repToken;
          console.log('   🔑 Adding Replicate auth header');
        }
      }
      try {
        var refResp = await fetch(voiceSampleUrl, { headers: fetchHeaders, signal: AbortSignal.timeout(15000) });
        if (refResp.ok) {
          refBuffer = Buffer.from(await refResp.arrayBuffer());
          refMime = detectAudioMime(refBuffer);
        } else {
          var errBody = '';
          try { errBody = await refResp.text(); } catch(_e) {}
          console.log('   ⚠️ URL download failed:', refResp.status, errBody.substring(0, 200));
        }
      } catch (dlErr) {
        console.log('   ⚠️ URL download error:', dlErr.message);
      }
    }

    if (!refBuffer || refBuffer.length < 1000) {
      console.log('   ❌ No valid reference audio available');
      if (refBuffer) {
        console.log('   ❌ Reference too small:', refBuffer.length, 'bytes');
        console.log('   ❌ Content preview:', refBuffer.toString('utf8').substring(0, 200));
      }
      return null;
    }

    console.log('   ✅ Reference audio ready:', refBuffer.length, 'bytes | Format:', refMime);

    // v63: Free GPU spaces crash on large files. Seed-VC only needs 3-5 seconds of voice.
    // v72: Increased to 500KB ≈ 5 sec WAV at 44.1kHz mono — better quality reference
    var MAX_REF_BYTES = 500000; // v72: 500KB ≈ 5 sec WAV — better cloning quality
    if (refBuffer.length > MAX_REF_BYTES) {
      console.log('   ✂️ Trimming reference from', Math.round(refBuffer.length/1024), 'KB to', Math.round(MAX_REF_BYTES/1024), 'KB');
      if (refMime === 'audio/wav') {
        var trimmed = refBuffer.slice(0, MAX_REF_BYTES);
        var dataSize = MAX_REF_BYTES - 44;
        var riffSize = MAX_REF_BYTES - 8;
        trimmed[4] = riffSize & 0xFF;
        trimmed[5] = (riffSize >> 8) & 0xFF;
        trimmed[6] = (riffSize >> 16) & 0xFF;
        trimmed[7] = (riffSize >> 24) & 0xFF;
        trimmed[40] = dataSize & 0xFF;
        trimmed[41] = (dataSize >> 8) & 0xFF;
        trimmed[42] = (dataSize >> 16) & 0xFF;
        trimmed[43] = (dataSize >> 24) & 0xFF;
        refBuffer = trimmed;
      } else {
        refBuffer = refBuffer.slice(0, MAX_REF_BYTES);
      }
      console.log('   ✅ Reference trimmed to', refBuffer.length, 'bytes');
    } else {
      console.log('   ✅ Reference size OK — sending full recording to Seed-VC');
    }
  } catch (prepErr) {
    console.log('   ❌ Audio preparation error:', prepErr.message);
    return null;
  }

  // Step 2: Try each Seed-VC space
  var semitones = parseInt(pitchShift) || 0;
  var attempts = 0;
  var globalStartTime = Date.now();
  var MAX_TOTAL_MS = 250000; // 250s — bail with 50s cushion before Vercel's 300s limit

  for (var s = 0; s < SEED_VC_SPACES.length; s++) {
    // v30: Check if we're running out of time
    var elapsed = Date.now() - globalStartTime;
    if (elapsed > MAX_TOTAL_MS) {
      console.log('   ⏰ Global timeout reached (' + Math.round(elapsed/1000) + 's) — stopping space attempts');
      break;
    }
    console.log('   ⏱️ Elapsed: ' + Math.round(elapsed/1000) + 's / ' + Math.round(MAX_TOTAL_MS/1000) + 's');
    
    var SPACE = SEED_VC_SPACES[s];
    console.log('   🌐 Trying space ' + (s + 1) + '/' + SEED_VC_SPACES.length + ': ' + SPACE);

    // Quick health check — skip dead/sleeping spaces fast
    try {
      var healthResp = await fetch(SPACE + '/gradio_api/info', {
        headers: getHFHeaders(),
        signal: AbortSignal.timeout(8000),
      });
      if (!healthResp.ok) {
        console.log('   ⏭️ Space unhealthy (HTTP ' + healthResp.status + ') — skipping');
        continue;
      }
      console.log('   ✅ Space is alive');
    } catch (healthErr) {
      console.log('   ⏭️ Space unreachable (' + healthErr.message + ') — skipping');
      continue;
    }

    // v30: 1 attempt per space — maximize spaces tried within 300s Vercel limit
    for (var attempt = 0; attempt < 1; attempt++) {
      attempts++;
      if (attempt > 0) {
        console.log('   🔄 Retry ' + (attempt + 1) + ' on ' + SPACE);
        await sleep(2000); // Brief pause before retry
      }

      try {
        var result = await trySeedVCSingleSpace(SPACE, songBuffer, refBuffer, refMime, semitones);
        if (result) {
          console.log('   ✅ Space succeeded: ' + SPACE + ' (attempt ' + (attempt + 1) + ')');
          return result;
        }
        console.log('   ❌ Space failed: ' + SPACE + ' (attempt ' + (attempt + 1) + ')');
      } catch (spaceErr) {
        console.log('   ❌ Space error (' + SPACE + '):', spaceErr.message);
      }
    }
  }

  console.log('   ❌ All Seed-VC spaces failed (' + attempts + ' total attempts across ' + SEED_VC_SPACES.length + ' spaces)');
  return null;
}

// ══════════════════════════════════════════════════
// Try a single Seed-VC space
// FIXED v12: Correct MIME types + HF auth
// ══════════════════════════════════════════════════
async function trySeedVCSingleSpace(SPACE, songBuffer, refBuffer, refMime, semitones) {
  try {
    var songMime = detectAudioMime(songBuffer);
    var songExt = mimeToExt(songMime);
    var refExt = mimeToExt(refMime);

    // Upload files with CORRECT MIME types
    var songPath = await uploadToGradio(SPACE, songBuffer, 'song.' + songExt, songMime);
    if (!songPath) { console.log('      ❌ Song upload failed'); return null; }
    console.log('      📤 Song uploaded:', songPath, '(' + songMime + ')');

    var refPath = await uploadToGradio(SPACE, refBuffer, 'reference.' + refExt, refMime);
    if (!refPath) { console.log('      ❌ Ref upload failed'); return null; }
    console.log('      📤 Reference uploaded:', refPath, '(' + refMime + ')');

    // Try /predict_1 (V1 singing voice conversion with F0 — best for singing)
    console.log('      🎶 Calling /predict_1 (singing VC with F0)...');
    var startTime = Date.now();
    var result1 = await callGradioPredict(SPACE, 'predict_1', [
      { path: songPath, meta: { _type: 'gradio.FileData' } },
      { path: refPath, meta: { _type: 'gradio.FileData' } },
      10,           // diffusion_steps — v72: use space default (10) to prevent OOM + speed up
      1.0,          // length_adjust
      0.7,          // inference_cfg_rate — v72: use space default (0.7) for better similarity
      true,         // f0_condition — CRITICAL for singing
      false,        // auto_f0_adjust — v52 FIX: FALSE so voice follows MELODY, not speaking range
      semitones,    // pitch_shift
    ]);

    if (result1) return result1;

    // v63: Skip V2 fallback if V1 took over 80 seconds — move to next space faster
    var elapsed = Date.now() - startTime;
    if (elapsed > 80000) {
      console.log('      ⏩ Skipping V2 fallback — V1 took', Math.round(elapsed/1000), 'sec, moving to next space');
      return null;
    }

    // Fallback: /predict (V2 speech model) — only if V1 failed quickly (error, not timeout)
    console.log('      🔄 Falling back to /predict (V2 model)...');
    var result2 = await callGradioPredict(SPACE, 'predict', [
      { path: songPath, meta: { _type: 'gradio.FileData' } },
      { path: refPath, meta: { _type: 'gradio.FileData' } },
      10,           // diffusion_steps — v72: use 10 to prevent OOM
      1.0,          // length_adjust
      0.0,          // intelligibility_cfg_rate
      0.7,          // similarity_cfg_rate — v72: use space default (0.7)
      0.9,          // top_p
      1.0,          // temperature
      1.0,          // repetition_penalty
      false,        // convert_style — v48: restored to original false (true was adding artifacts)
      false,        // anonymization_only
    ]);

    return result2;
  } catch (e) {
    console.log('      ❌ Single-space exception:', e.message);
    return null;
  }
}

// ── Upload a buffer to Gradio's upload endpoint ──
// FIXED v12: HF auth headers + correct MIME type
async function uploadToGradio(spaceUrl, buffer, filename, mime) {
  try {
    var formData = new FormData();
    var blob = new Blob([buffer], { type: mime || 'audio/wav' });
    formData.append('files', blob, filename);

    var headers = getHFHeaders();

    var resp = await fetch(spaceUrl + '/gradio_api/upload', {
      method: 'POST',
      headers: headers,
      body: formData,
      signal: AbortSignal.timeout(30000),
    });

    if (!resp.ok) {
      var errText = '';
      try { errText = await resp.text(); } catch (_e) {}
      console.log('      ❌ Upload failed: HTTP ' + resp.status + ' — ' + errText.substring(0, 200));
      if (resp.status === 401 || resp.status === 403) {
        console.log('      🔑 HINT: This space requires HF_TOKEN. Add it to Vercel env vars.');
      }
      return null;
    }

    var paths = await resp.json();
    return Array.isArray(paths) ? paths[0] : null;
  } catch (e) {
    console.log('      ❌ Upload exception: ' + e.message);
    return null;
  }
}

// ── Call a Gradio predict endpoint and poll for results ──
// FIXED v12: HF auth headers + 5 minute timeout
async function callGradioPredict(spaceUrl, endpointName, dataArray) {
  try {
    var headers = getHFHeaders();
    headers['Content-Type'] = 'application/json';

    var callResp = await fetch(spaceUrl + '/gradio_api/call/' + endpointName, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ data: dataArray }),
      signal: AbortSignal.timeout(30000),
    });

    if (!callResp.ok) {
      var errText = '';
      try { errText = await callResp.text(); } catch (_e) {}
      console.log('      ❌ ' + endpointName + ' call failed: HTTP ' + callResp.status + ' — ' + errText.substring(0, 150));
      if (callResp.status === 401 || callResp.status === 403) {
        console.log('      🔑 HINT: Set HF_TOKEN in Vercel env vars for this space.');
      }
      return null;
    }

    var callData = await callResp.json();
    if (!callData.event_id) {
      console.log('      ❌ ' + endpointName + ': no event_id');
      return null;
    }

    console.log('      📋 Event: ' + callData.event_id);

    // Poll via SSE — v63: 90 sec per space — mmwmm/niaodtianatng need 60-80s to process
    var pollHeaders = getHFHeaders();
    var resultResp = await fetch(
      spaceUrl + '/gradio_api/call/' + endpointName + '/' + callData.event_id,
      { headers: pollHeaders, signal: AbortSignal.timeout(90000) }
    );

    if (!resultResp.ok) {
      console.log('      ❌ Result fetch failed: HTTP ' + resultResp.status);
      return null;
    }

    var sseText = await resultResp.text();
    console.log('      📥 SSE response length: ' + sseText.length);
    // v26: Log raw SSE for debugging null results
    if (sseText.length < 200) {
      console.log('      📥 SSE raw: ' + sseText.replace(/\n/g, ' | '));
    }

    // Parse SSE events — v72: more robust parsing
    var lines = sseText.split('\n');
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('event: error')) {
        var errLine = lines[i + 1];
        if (errLine && errLine.startsWith('data: ')) {
          console.log('      ❌ Seed-VC error: ' + errLine.substring(6, 300));
        }
        return null;
      }

      if (lines[i].startsWith('event: complete')) {
        var dataLine = lines[i + 1];
        if (dataLine && dataLine.startsWith('data: ')) {
          try {
            var data = JSON.parse(dataLine.substring(6));
            console.log('      📋 Parsed data type:', typeof data, '| isArray:', Array.isArray(data), '| length:', Array.isArray(data) ? data.length : 'N/A');
            
            if (Array.isArray(data)) {
              // v72: Find the first non-streaming file output (skip HLS/m3u8 streams)
              for (var di = data.length - 1; di >= 0; di--) {
                var item = data[di];
                if (!item) continue;
                // Skip streaming entries (HLS playlists)
                if (item.is_stream) {
                  console.log('      ⏭️ Skipping stream entry at index', di);
                  continue;
                }
                if (item.url && item.url.includes('.wav')) {
                  console.log('      ✅ ' + endpointName + ' succeeded! (index ' + di + ')');
                  return item.url;
                }
                if (item.url) {
                  console.log('      ✅ ' + endpointName + ' succeeded with URL (index ' + di + ')');
                  return item.url;
                }
                if (item.path) {
                  var url = spaceUrl + '/gradio_api/file=' + item.path;
                  console.log('      ✅ ' + endpointName + ' succeeded (path-based, index ' + di + ')');
                  return url;
                }
              }
            }
          } catch (parseErr) {
            console.log('      ⚠️ JSON parse error: ' + parseErr.message);
          }
        }
      }
    }

    console.log('      ❌ ' + endpointName + ': no valid output in SSE stream');
    return null;
  } catch (e) {
    console.log('      ❌ ' + endpointName + ' exception: ' + e.message);
    return null;
  }
}
