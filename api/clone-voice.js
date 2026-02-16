// api/clone-voice.js — Voice cloning with 3-tier reliability (v73 — Dedicated + Free + Replicate)
// 
// Tier 0: Seed-VC via DEDICATED HuggingFace Inference Endpoint (zero-shot, YOUR voice, PAID GPU)
//         → Set SEED_VC_ENDPOINT env var to enable (e.g. https://your-endpoint.hf.space)
//         → Reliable, fast, uses YOUR actual voice — the gold standard
//
// Tier 1: Seed-VC via FREE HuggingFace spaces (zero-shot, YOUR voice, shared GPU)
//         → Same quality as Tier 0 but unreliable (timeouts, crashes, cold starts)
//         → Free but only works ~60% of the time
//
// Tier 2: Replicate RVC (gender-matched preset voice, PAID per-run ~$0.034)
//         → Reliable but uses PRESET voice (Ariana Grande / OG), not YOUR voice
//         → Guaranteed fallback — never fails unless API is down
//
// Keys: HF_TOKEN (REQUIRED for PRO benefits on free spaces + dedicated endpoint auth)
//       REPLICATE_API_TOKEN (required for Tier 2 fallback)
//       SEED_VC_ENDPOINT (optional — your dedicated paid Seed-VC endpoint URL)

// ── Seed-VC HuggingFace spaces to try (in order) ──
// These are FREE community-hosted spaces — unreliable but free
var SEED_VC_SPACES = [
  'https://mmwmm-seed-vc.hf.space',
  'https://niaodtianatng-seed-vc.hf.space',
  'https://plachta-seed-vc.hf.space',
  'https://khavailed1-seed-vc.hf.space',
  'https://uniaff-seed-vc.hf.space',
  'https://soiz1-seed-vc.hf.space',
];

module.exports = async function handler(req, res) {
  console.log('🔔 clone-voice function invoked:', req.method);
  
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  
  // GET health check
  if (req.method === 'GET') {
    var dedicatedUrl = process.env.SEED_VC_ENDPOINT;
    return res.status(200).json({ 
      status: 'ok', 
      version: 'v73-THREE-TIER',
      method: 'dedicated-seed-vc + free-seed-vc + replicate-fallback',
      tier0_dedicated: dedicatedUrl ? 'CONFIGURED (' + dedicatedUrl.substring(0, 40) + '...)' : 'NOT SET (add SEED_VC_ENDPOINT env var)',
      tier1_freeSpaces: SEED_VC_SPACES.length + ' spaces configured',
      tier2_replicate: process.env.REPLICATE_API_TOKEN ? 'SET' : 'NOT SET',
      hfToken: process.env.HF_TOKEN ? 'SET (PRO benefits active)' : 'NOT SET',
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

    var dedicatedEndpoint = process.env.SEED_VC_ENDPOINT;
    var REP = process.env.REPLICATE_API_TOKEN;
    var HF = process.env.HF_TOKEN;

    console.log('══════════════════════════════════════');
    console.log('🎤 VOICE CLONE REQUEST (v73 — THREE-TIER RELIABILITY)');
    console.log('   Song URL:', songUrl ? songUrl.substring(0, 80) : 'NONE');
    console.log('   Song base64:', songBase64 ? Math.round(songBase64.length / 1024) + ' KB' : 'NONE');
    console.log('   Trained model:', voiceModelUrl ? voiceModelUrl.substring(0, 80) : 'NONE');
    console.log('   Voice sample URL:', voiceSampleUrl ? voiceSampleUrl.substring(0, 80) : 'NONE');
    console.log('   Reference base64:', referenceAudioBase64 ? Math.round(referenceAudioBase64.length / 1024) + ' KB' : 'NONE');
    console.log('   Reference type:', referenceAudioType);
    console.log('   Gender:', gender, '| Pitch:', pitchShift);
    console.log('   TIER 0 Dedicated:', dedicatedEndpoint ? 'YES (' + dedicatedEndpoint.substring(0, 40) + ')' : 'NOT CONFIGURED');
    console.log('   TIER 1 Free spaces:', SEED_VC_SPACES.length + ' available');
    console.log('   TIER 2 Replicate:', REP ? 'SET (' + REP.substring(0, 8) + '...)' : 'NOT SET');
    console.log('   HF_TOKEN:', HF ? 'SET (PRO)' : 'NOT SET');
    console.log('══════════════════════════════════════');

    if (!songUrl && !songBase64) return res.status(400).json({ error: 'songUrl or songBase64 required' });

    // ══════════════════════════════════════════════════
    // PREPARE AUDIO (shared by Tier 0 and Tier 1)
    // ══════════════════════════════════════════════════
    var prepared = await prepareAudioBuffers(
      songUrl, songBase64, songBase64Type,
      voiceSampleUrl, referenceAudioBase64, referenceAudioType
    );

    var hasSeedVCInputs = prepared && prepared.songBuffer && prepared.refBuffer;

    // ══════════════════════════════════════════════════
    // TIER 0: DEDICATED Seed-VC Endpoint (YOUR voice, PAID, RELIABLE)
    // ══════════════════════════════════════════════════
    if (dedicatedEndpoint && hasSeedVCInputs) {
      console.log('');
      console.log('🥇 TIER 0: Dedicated Seed-VC Endpoint');
      console.log('   Endpoint:', dedicatedEndpoint);
      console.log('   → Paid GPU, always on, YOUR voice');
      
      var semitones = parseInt(pitchShift) || 0;
      var dedicatedResult = await trySeedVCDedicated(
        dedicatedEndpoint, 
        prepared.songBuffer, 
        prepared.refBuffer, 
        prepared.refMime, 
        semitones
      );
      
      if (dedicatedResult) {
        console.log('✅ TIER 0 SUCCESS — Voice cloned with YOUR voice on dedicated GPU! 🎤🏆');
        return ok(res, dedicatedResult, 'seed-vc-dedicated', 'Voice cloned with your voice (dedicated endpoint)! 🎤');
      }
      
      console.log('⚠️ TIER 0 FAILED — Dedicated endpoint returned no result');
    } else if (!dedicatedEndpoint) {
      console.log('');
      console.log('⏭️ TIER 0: SKIPPED (no SEED_VC_ENDPOINT configured)');
      console.log('   💡 TIP: Set SEED_VC_ENDPOINT in Vercel env vars for reliable voice cloning');
    } else {
      console.log('');
      console.log('⏭️ TIER 0: SKIPPED (no valid audio prepared for Seed-VC)');
    }

    // ══════════════════════════════════════════════════
    // TIER 1: FREE Seed-VC Spaces (YOUR voice, FREE, UNRELIABLE)
    // ══════════════════════════════════════════════════
    if (hasSeedVCInputs) {
      console.log('');
      console.log('🥈 TIER 1: Free Seed-VC Spaces (zero-shot, your voice)');
      console.log('   HF_TOKEN:', HF ? 'SET (PRO benefits active)' : 'NOT SET (no priority)');
      
      var semitones2 = parseInt(pitchShift) || 0;
      var seedResult = await trySeedVCFreeSpaces(
        prepared.songBuffer, prepared.refBuffer, prepared.refMime, semitones2
      );
      
      if (seedResult) {
        console.log('✅ TIER 1 SUCCESS — Voice cloned with YOUR voice (free space)! 🎤');
        return ok(res, seedResult, 'seed-vc-hf-free', 'Voice cloned with your voice! 🎤');
      }
      
      console.log('⚠️ TIER 1 FAILED — All free Seed-VC spaces failed or timed out');
    } else {
      console.log('');
      console.log('⏭️ TIER 1: SKIPPED (no valid audio for Seed-VC)');
    }

    // ══════════════════════════════════════════════════
    // TIER 2: Replicate RVC (PRESET voice, PAID, RELIABLE)
    // ══════════════════════════════════════════════════
    if (!REP) {
      console.log('');
      console.log('❌ TIER 2: No REPLICATE_API_TOKEN — cannot fallback');
      return res.status(503).json({
        success: false,
        error: 'Voice cloning failed. All Seed-VC endpoints unavailable and no Replicate fallback configured.',
        method: 'none',
      });
    }

    console.log('');
    console.log('🥉 TIER 2: Replicate RVC (preset voice, reliable fallback)');

    // Upload songBase64 to get URL if needed for Replicate
    var replicateSongUrl = songUrl;
    
    if (!replicateSongUrl && songBase64) {
      console.log('   📤 No songUrl — uploading songBase64 for Replicate...');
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
          console.log('   ✅ Uploaded vocals for Replicate:', replicateSongUrl ? replicateSongUrl.substring(0, 80) : 'null');
        } else {
          console.log('   ⚠️ Upload failed:', uploadResp.status);
        }
      } catch (uploadErr) {
        console.log('   ⚠️ Upload error:', uploadErr.message);
      }
    }

    if (!replicateSongUrl) {
      console.log('   ❌ No song URL for Replicate');
      return res.status(503).json({
        success: false,
        error: 'Voice cloning failed. Could not prepare audio for any method.',
        method: 'none',
      });
    }

    var presetModel = pickGenderPreset(gender);
    console.log('   🎤 Using preset voice:', presetModel);
    var rvcResult = await tryReplicateRVC(replicateSongUrl, pitchShift, REP, { rvc_model: presetModel });
    
    if (rvcResult) {
      console.log('✅ TIER 2 SUCCESS — Voice cloned with preset voice');
      return ok(res, rvcResult, 'replicate-rvc-preset', 'Voice cloned with preset voice (your-voice methods unavailable)');
    }
    
    console.log('❌ TIER 2 FAILED — Replicate also failed');

    // ══════════════════════════════════════════════════
    // ALL TIERS FAILED
    // ══════════════════════════════════════════════════
    console.log('');
    console.log('❌ ═══════════════════════════════════');
    console.log('❌ VOICE CLONING COMPLETELY FAILED');
    console.log('❌ Tier 0 (Dedicated):', dedicatedEndpoint ? 'FAILED' : 'NOT CONFIGURED');
    console.log('❌ Tier 1 (Free Spaces): FAILED');
    console.log('❌ Tier 2 (Replicate): FAILED');
    console.log('❌ ═══════════════════════════════════');
    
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
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46) return 'audio/wav';
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return 'audio/webm';
  if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) return 'audio/ogg';
  if ((buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) ||
      (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (buffer[0] === 0x66 && buffer[1] === 0x4c && buffer[2] === 0x61 && buffer[3] === 0x43) return 'audio/flac';
  return 'audio/wav';
}

// ── Get file extension from MIME ──
function mimeToExt(mime) {
  var map = { 'audio/wav': 'wav', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/flac': 'flac' };
  return map[mime] || 'wav';
}

// ── Get HF auth headers ──
function getHFHeaders() {
  var headers = {};
  var token = process.env.HF_TOKEN;
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return headers;
}


// ══════════════════════════════════════════════════════════════
// AUDIO PREPARATION (shared by Tier 0 and Tier 1)
// Downloads/decodes song + reference, validates, trims
// ══════════════════════════════════════════════════════════════
async function prepareAudioBuffers(songUrl, songBase64, songBase64Type, voiceSampleUrl, referenceAudioBase64, referenceAudioType) {
  var songBuffer = null;
  var refBuffer = null;
  var refMime = 'audio/wav';

  try {
    // ── Get song audio ──
    if (songBase64) {
      console.log('   🎵 Using base64 vocals directly');
      var b64clean = songBase64.replace(/^data:audio\/[a-zA-Z0-9.+-]+;base64,/, '');
      songBuffer = Buffer.from(b64clean, 'base64');
      console.log('   ✅ Song from base64:', songBuffer.length, 'bytes');
    } else if (songUrl) {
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

    // Sanity check
    if (songBuffer.length < 50000) {
      console.log('   ⚠️ Song too small (' + songBuffer.length + ' bytes) — likely bad URL or error page');
      console.log('   ⚠️ First 200 bytes:', songBuffer.slice(0, 200).toString('utf8').substring(0, 200));
      return null;
    }

    // Safe WAV trimming only (never byte-slice compressed formats)
    var songMimeCheck = detectAudioMime(songBuffer);
    var MAX_SONG_BYTES = 1500000;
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
      console.log('   ⚠️ Compressed song is ' + Math.round(songBuffer.length/1024) + ' KB — sending full');
    }
    console.log('   ✅ Song ready:', songBuffer.length, 'bytes (' + Math.round(songBuffer.length/1024) + ' KB)');

    // ── Get reference audio ──
    if (referenceAudioBase64) {
      console.log('   🎙️ Using base64 reference audio (preferred)...');
      var b64 = referenceAudioBase64.replace(/^data:audio\/[a-zA-Z0-9.+-]+;base64,/, '');
      refBuffer = Buffer.from(b64, 'base64');
      refMime = detectAudioMime(refBuffer);
      console.log('   ✅ Reference from base64:', refBuffer.length, 'bytes | Format:', refMime);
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
      console.log('   🎙️ Downloading reference audio from URL...');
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
      }
      return null;
    }

    console.log('   ✅ Reference audio ready:', refBuffer.length, 'bytes | Format:', refMime);

    // Trim reference if needed (Seed-VC only needs 3-5 seconds)
    var MAX_REF_BYTES = 500000;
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
    }

    return { songBuffer: songBuffer, refBuffer: refBuffer, refMime: refMime };
  } catch (prepErr) {
    console.log('   ❌ Audio preparation error:', prepErr.message);
    return null;
  }
}


// ══════════════════════════════════════════════════════════════
// TIER 0: DEDICATED Seed-VC Endpoint
// Same Gradio API as free spaces but on a paid, always-on GPU
// Higher timeouts + more diffusion steps = better quality
// ══════════════════════════════════════════════════════════════
async function trySeedVCDedicated(endpointUrl, songBuffer, refBuffer, refMime, semitones) {
  try {
    // Health check with generous timeout (dedicated should always be warm)
    console.log('   🏥 Checking dedicated endpoint health...');
    try {
      var healthResp = await fetch(endpointUrl + '/gradio_api/info', {
        headers: getHFHeaders(),
        signal: AbortSignal.timeout(15000),
      });
      if (!healthResp.ok) {
        console.log('   ❌ Dedicated endpoint unhealthy: HTTP', healthResp.status);
        if (healthResp.status === 401 || healthResp.status === 403) {
          console.log('   🔑 HINT: Your HF_TOKEN may not have access to this endpoint');
        }
        return null;
      }
      console.log('   ✅ Dedicated endpoint is alive and healthy');
    } catch (healthErr) {
      console.log('   ❌ Dedicated endpoint unreachable:', healthErr.message);
      console.log('   💡 Check that SEED_VC_ENDPOINT URL is correct and endpoint is running');
      return null;
    }

    var songMime = detectAudioMime(songBuffer);
    var songExt = mimeToExt(songMime);
    var refExt = mimeToExt(refMime);

    // Upload files
    var songPath = await uploadToGradio(endpointUrl, songBuffer, 'song.' + songExt, songMime);
    if (!songPath) { console.log('   ❌ Song upload to dedicated failed'); return null; }
    console.log('   📤 Song uploaded to dedicated:', songPath);

    var refPath = await uploadToGradio(endpointUrl, refBuffer, 'reference.' + refExt, refMime);
    if (!refPath) { console.log('   ❌ Ref upload to dedicated failed'); return null; }
    console.log('   📤 Reference uploaded to dedicated:', refPath);

    // V1 singing voice conversion (with F0) — use more diffusion steps on dedicated GPU
    // Dedicated GPU can handle 25 steps without timeout (free spaces need 10)
    console.log('   🎶 Calling dedicated /predict_1 (singing VC with F0, 25 steps)...');
    console.log('   🎚️ Pitch shift:', semitones, 'semitones');
    var result1 = await callGradioPredict(endpointUrl, 'predict_1', [
      { path: songPath, meta: { _type: 'gradio.FileData' } },
      { path: refPath, meta: { _type: 'gradio.FileData' } },
      25,           // diffusion_steps — dedicated GPU can handle more = better quality
      1.0,          // length_adjust
      0.7,          // inference_cfg_rate
      true,         // f0_condition — CRITICAL for singing
      semitones === 0,  // auto_f0_adjust — ON when no manual shift, OFF when shifting
      semitones,    // pitch_shift
    ], 180000);     // 180 sec timeout for dedicated (vs 90 for free)

    if (result1) return result1;

    // Fallback: V2 speech model on dedicated
    console.log('   🔄 Falling back to dedicated /predict (V2 model)...');
    var result2 = await callGradioPredict(endpointUrl, 'predict', [
      { path: songPath, meta: { _type: 'gradio.FileData' } },
      { path: refPath, meta: { _type: 'gradio.FileData' } },
      25,           // diffusion_steps — more steps on dedicated
      1.0,          // length_adjust
      0.0,          // intelligibility_cfg_rate
      0.7,          // similarity_cfg_rate
      0.9,          // top_p
      1.0,          // temperature
      1.0,          // repetition_penalty
      false,        // convert_style
      false,        // anonymization_only
    ], 180000);

    return result2;
  } catch (e) {
    console.log('   ❌ Dedicated endpoint exception:', e.message);
    return null;
  }
}


// ══════════════════════════════════════════════════════════════
// TIER 1: FREE Seed-VC Spaces (multi-space fallback)
// ══════════════════════════════════════════════════════════════
async function trySeedVCFreeSpaces(songBuffer, refBuffer, refMime, semitones) {
  var attempts = 0;
  var globalStartTime = Date.now();
  var MAX_TOTAL_MS = 250000; // 250s — bail with 50s cushion before Vercel's 300s limit

  for (var s = 0; s < SEED_VC_SPACES.length; s++) {
    var elapsed = Date.now() - globalStartTime;
    if (elapsed > MAX_TOTAL_MS) {
      console.log('   ⏰ Global timeout reached (' + Math.round(elapsed/1000) + 's) — stopping');
      break;
    }
    console.log('   ⏱️ Elapsed: ' + Math.round(elapsed/1000) + 's / ' + Math.round(MAX_TOTAL_MS/1000) + 's');
    
    var SPACE = SEED_VC_SPACES[s];
    console.log('   🌐 Trying space ' + (s + 1) + '/' + SEED_VC_SPACES.length + ': ' + SPACE);

    // Quick health check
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

    attempts++;
    try {
      var result = await trySeedVCSingleSpace(SPACE, songBuffer, refBuffer, refMime, semitones);
      if (result) {
        console.log('   ✅ Space succeeded: ' + SPACE);
        return result;
      }
      console.log('   ❌ Space failed: ' + SPACE);
    } catch (spaceErr) {
      console.log('   ❌ Space error (' + SPACE + '):', spaceErr.message);
    }
  }

  console.log('   ❌ All free Seed-VC spaces failed (' + attempts + ' attempts across ' + SEED_VC_SPACES.length + ' spaces)');
  return null;
}


// ══════════════════════════════════════════════════════════════
// Try a single Seed-VC space (used by Tier 1)
// ══════════════════════════════════════════════════════════════
async function trySeedVCSingleSpace(SPACE, songBuffer, refBuffer, refMime, semitones) {
  try {
    var songMime = detectAudioMime(songBuffer);
    var songExt = mimeToExt(songMime);
    var refExt = mimeToExt(refMime);

    var songPath = await uploadToGradio(SPACE, songBuffer, 'song.' + songExt, songMime);
    if (!songPath) { console.log('      ❌ Song upload failed'); return null; }
    console.log('      📤 Song uploaded:', songPath, '(' + songMime + ')');

    var refPath = await uploadToGradio(SPACE, refBuffer, 'reference.' + refExt, refMime);
    if (!refPath) { console.log('      ❌ Ref upload failed'); return null; }
    console.log('      📤 Reference uploaded:', refPath, '(' + refMime + ')');

    // V1 singing voice conversion with F0
    console.log('      🎶 Calling /predict_1 (singing VC with F0)...');
    console.log('      🎚️ Pitch shift:', semitones, 'semitones');
    var startTime = Date.now();
    var result1 = await callGradioPredict(SPACE, 'predict_1', [
      { path: songPath, meta: { _type: 'gradio.FileData' } },
      { path: refPath, meta: { _type: 'gradio.FileData' } },
      10,           // diffusion_steps — keep low on free GPU to prevent OOM
      1.0,          // length_adjust
      0.7,          // inference_cfg_rate
      true,         // f0_condition — CRITICAL for singing
      semitones === 0,  // auto_f0_adjust — ON when no manual shift, OFF when shifting
      semitones,    // pitch_shift
    ]);

    if (result1) return result1;

    // Skip V2 fallback if V1 took too long
    var elapsed = Date.now() - startTime;
    if (elapsed > 80000) {
      console.log('      ⏩ Skipping V2 fallback — V1 took', Math.round(elapsed/1000), 'sec');
      return null;
    }

    // V2 speech model fallback
    console.log('      🔄 Falling back to /predict (V2 model)...');
    var result2 = await callGradioPredict(SPACE, 'predict', [
      { path: songPath, meta: { _type: 'gradio.FileData' } },
      { path: refPath, meta: { _type: 'gradio.FileData' } },
      10,           // diffusion_steps
      1.0,          // length_adjust
      0.0,          // intelligibility_cfg_rate
      0.7,          // similarity_cfg_rate
      0.9,          // top_p
      1.0,          // temperature
      1.0,          // repetition_penalty
      false,        // convert_style
      false,        // anonymization_only
    ]);

    return result2;
  } catch (e) {
    console.log('      ❌ Single-space exception:', e.message);
    return null;
  }
}


// ══════════════════════════════════════════════════════════════
// Replicate RVC — TIER 2 reliable fallback with preset voices
// ══════════════════════════════════════════════════════════════
async function tryReplicateRVC(songUrl, pitchShift, apiToken, modelConfig) {
  try {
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


// ══════════════════════════════════════════════════════════════
// GRADIO HELPERS — Upload files + call predict endpoints
// ══════════════════════════════════════════════════════════════

// Upload a buffer to Gradio's upload endpoint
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
        console.log('      🔑 HINT: This space/endpoint requires HF_TOKEN.');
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

// Call a Gradio predict endpoint and poll for results
// timeoutMs defaults to 90000 (90s) for free spaces, higher for dedicated
async function callGradioPredict(spaceUrl, endpointName, dataArray, timeoutMs) {
  var pollTimeout = timeoutMs || 90000;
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
        console.log('      🔑 HINT: Set HF_TOKEN in Vercel env vars.');
      }
      return null;
    }

    var callData = await callResp.json();
    if (!callData.event_id) {
      console.log('      ❌ ' + endpointName + ': no event_id');
      return null;
    }

    console.log('      📋 Event: ' + callData.event_id + ' (timeout: ' + Math.round(pollTimeout/1000) + 's)');

    // Poll via SSE
    var pollHeaders = getHFHeaders();
    var resultResp = await fetch(
      spaceUrl + '/gradio_api/call/' + endpointName + '/' + callData.event_id,
      { headers: pollHeaders, signal: AbortSignal.timeout(pollTimeout) }
    );

    if (!resultResp.ok) {
      console.log('      ❌ Result fetch failed: HTTP ' + resultResp.status);
      return null;
    }

    var sseText = await resultResp.text();
    console.log('      📥 SSE response length: ' + sseText.length);
    if (sseText.length < 200) {
      console.log('      📥 SSE raw: ' + sseText.replace(/\n/g, ' | '));
    }

    // Parse SSE events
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
              for (var di = data.length - 1; di >= 0; di--) {
                var item = data[di];
                if (!item) continue;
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
