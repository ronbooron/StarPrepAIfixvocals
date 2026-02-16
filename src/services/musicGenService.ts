import { SongResult } from '../types';

// API is on the same domain (Vercel serverless functions)
const API_BASE_URL = '';

/**
 * Client-side pitch shift using Web Audio API
 * Uses playbackRate for reliable cross-browser pitch shifting
 * semitones: -12 to +12 (negative = lower, positive = higher)
 */
async function applyPitchShift(audioUrl: string, semitones: number, onProgress?: (status: string) => void): Promise<string> {
  if (semitones === 0) return audioUrl;
  
  console.log(`🎚️ Applying pitch shift: ${semitones > 0 ? '+' : ''}${semitones} semitones`);
  if (onProgress) onProgress(`🎚️ Adjusting pitch ${semitones > 0 ? 'up' : 'down'} ${Math.abs(semitones)} semitones...`);

  try {
    // Fetch and decode the audio
    const response = await fetch(audioUrl);
    if (!response.ok) throw new Error(`Fetch failed: ${response.status}`);
    const arrayBuffer = await response.arrayBuffer();
    console.log('🎚️ Fetched audio for pitch shift:', Math.round(arrayBuffer.byteLength / 1024), 'KB');
    
    const audioContext = new AudioContext();
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer.slice(0));
    
    // Pitch shift via resampling: change the sample rate interpretation
    // This shifts pitch without needing OfflineAudioContext.detune (better browser support)
    const playbackRate = Math.pow(2, semitones / 12);
    const newLength = Math.round(audioBuffer.length / playbackRate);
    
    // Create output buffer at original sample rate but adjusted length  
    const offlineCtx = new OfflineAudioContext(
      audioBuffer.numberOfChannels,
      newLength,
      audioBuffer.sampleRate
    );
    
    const source = offlineCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.playbackRate.value = playbackRate;
    source.connect(offlineCtx.destination);
    source.start(0);
    
    const renderedBuffer = await offlineCtx.startRendering();
    
    // Encode to WAV blob
    const wavBlob = audioBufferToWav(renderedBuffer);
    const blobUrl = URL.createObjectURL(wavBlob);
    
    console.log(`✅ Pitch shifted by ${semitones} semitones (rate: ${playbackRate.toFixed(3)})`);
    audioContext.close();
    
    return blobUrl;
  } catch (err) {
    console.warn('⚠️ Client-side pitch shift failed, returning original:', err);
    return audioUrl;
  }
}

/**
 * Encode AudioBuffer to WAV Blob
 */
function audioBufferToWav(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const format = 1; // PCM
  const bitDepth = 16;
  
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataLength = buffer.length * blockAlign;
  const headerLength = 44;
  const totalLength = headerLength + dataLength;
  
  const wav = new ArrayBuffer(totalLength);
  const view = new DataView(wav);
  
  // WAV header
  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, totalLength - 8, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataLength, true);
  
  // Interleave channels
  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      let sample = buffer.getChannelData(ch)[i];
      sample = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
      offset += 2;
    }
  }
  
  return new Blob([wav], { type: 'audio/wav' });
}

/**
 * Converts a Blob to base64 string
 */
async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64 = (reader.result as string).split(',')[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Poll for song completion - runs on frontend to avoid server timeout
 */
// Track last song generation IDs for Kie.ai vocal separation
let lastSongTaskId: string | null = null;
let lastSongAudioId: string | null = null;

async function pollForSong(taskId: string, onProgress?: (status: string) => void): Promise<string> {
  const maxAttempts = 240; // 8 minutes max (2 sec intervals)
  let attempts = 0;
  
  while (attempts < maxAttempts) {
    attempts++;
    
    if (onProgress) {
      if (attempts < 10) onProgress('Starting generation...');
      else if (attempts < 30) onProgress('AI is composing your song...');
      else if (attempts < 60) onProgress('Adding vocals and mixing...');
      else if (attempts < 120) onProgress('Still working... complex songs take longer...');
      else onProgress('Almost done, hang tight...');
    }
    
    try {
      const response = await fetch(`${API_BASE_URL}/api/check-song?taskId=${taskId}`);
      const result = await response.json();
      
      console.log(`🔍 Poll ${attempts}: status=${result.status}`);
      
      if (result.ready && result.audioUrl) {
        console.log('✅ Song ready:', result.audioUrl);
        lastSongTaskId = taskId;
        lastSongAudioId = result.audioId || null;
        console.log('   Saved IDs for vocal sep — taskId:', taskId, 'audioId:', lastSongAudioId);
        return result.audioUrl;
      }
      
      if (result.status === 'FAILED') {
        throw new Error(result.error || 'Song generation failed');
      }
      
      // Wait 2 seconds before next poll
      await new Promise(resolve => setTimeout(resolve, 2000));
      
    } catch (error) {
      console.error('Poll error:', error);
      // Continue polling on network errors
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  
  throw new Error('Song generation is taking longer than usual. Kie.ai servers may be busy — please try again in a moment!');
}

/**
 * Generates audio track from song data using Kie.ai (Suno V5)
 * Uses polling approach to avoid Vercel timeout
 */
export async function generateTrackAudio(
  song: SongResult, 
  onProgress?: (status: string) => void,
  vocalGender: string = 'f'
): Promise<string> {
  console.log('🎵 Starting audio generation for:', song.title);

  try {
    // Step 1: Start the generation (returns immediately)
    if (onProgress) onProgress('Initializing AI composer...');
    
    const startResponse = await fetch(`${API_BASE_URL}/api/start-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lyrics: song.rawLyrics || song.lyrics,  // v28: prefer theme prompt over display lyrics
        style: song.genre || 'Pop',
        title: song.title || 'StarPrep Song',
        vocalGender: vocalGender,
      }),
    });

    if (!startResponse.ok) {
      const errorData = await startResponse.json().catch(() => ({}));
      throw new Error(errorData.error || `Server error: ${startResponse.status}`);
    }

    const startResult = await startResponse.json();
    
    if (!startResult.success || !startResult.taskId) {
      throw new Error(startResult.error || 'Failed to start generation');
    }

    console.log('✅ Generation started, taskId:', startResult.taskId);
    
    // Step 2: Poll for completion (runs on frontend)
    const audioUrl = await pollForSong(startResult.taskId, onProgress);
    
    return audioUrl;
    
  } catch (error) {
    console.error('❌ Audio generation failed:', error);
    throw error;
  }
}

/**
 * Generates instrumental track (karaoke version) using Kie.ai
 */
export async function generateInstrumentalTrack(
  song: SongResult,
  onProgress?: (status: string) => void
): Promise<string> {
  console.log('🎵 Starting instrumental track for:', song.title);

  try {
    if (onProgress) onProgress('Initializing instrumental generation...');
    
    const startResponse = await fetch(`${API_BASE_URL}/api/start-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lyrics: song.rawLyrics || song.lyrics,  // v28: prefer theme prompt
        style: song.genre || 'Pop',
        title: song.title || 'StarPrep Song (Instrumental)',
        instrumental: true,
      }),
    });

    if (!startResponse.ok) {
      const errorData = await startResponse.json().catch(() => ({}));
      throw new Error(errorData.error || `Server error: ${startResponse.status}`);
    }

    const startResult = await startResponse.json();
    
    if (!startResult.success || !startResult.taskId) {
      throw new Error(startResult.error || 'Failed to start generation');
    }

    console.log('✅ Instrumental started, taskId:', startResult.taskId);
    
    const audioUrl = await pollForSong(startResult.taskId, onProgress);
    
    return audioUrl;
    
  } catch (error) {
    console.error('❌ Instrumental generation failed:', error);
    throw error;
  }
}

/**
 * Clones the user's voice and applies it to a track
 * 
 * v13 PIPELINE (fixed):
 *   1. Generate base song via Kie.ai
 *   2. Separate stems (vocals + instrumental stems) via Demucs
 *   3. Clone voice onto ISOLATED VOCALS via Seed-VC
 *   4. Mix cloned vocals + CLEAN instrumental (from stems, not original song)
 *   5. Return blob URL of the final mixed result
 *
 * v13 KEY FIX: When Demucs returns 4 stems, we combine drums+bass+other
 * into a clean instrumental instead of using the original song (which had
 * AI vocals bleeding through, making the result sound like crap)
 */
export async function generateClonedTrack(
  song: SongResult, 
  referenceAudio: File | Blob,
  voiceModel: string,
  onProgress?: (status: string) => void,
  gender: string = 'f',
  pitchShift: number = 0
): Promise<string> {
  console.log('🎤 Generating cloned track (v13 pipeline — clean instrumental)...');
  console.log('   Song:', song.title);

  // v33: Track the base song URL outside try so fallback can use it
  let fallbackSongUrl: string | null = song.audioUrl || null;

  try {
    // Gather all voice data from localStorage
    const savedVoiceSampleUrl = localStorage.getItem('starprep_voice_sample_url');
    const savedGender = localStorage.getItem('starprep_voice_gender') || gender;
    const isMale = savedGender === 'm' || savedGender === 'male';
    const savedVoiceBase64 = localStorage.getItem('starprep_voice_base64');
    const savedVoiceBase64Type = localStorage.getItem('starprep_voice_base64_type') || 'audio/wav';

    console.log('   Voice base64:', savedVoiceBase64 ? `${Math.round(savedVoiceBase64.length / 1024)} KB` : 'None');
    console.log('   Voice sample URL:', savedVoiceSampleUrl ? savedVoiceSampleUrl.substring(0, 60) : 'None');
    console.log('   Gender:', savedGender);

    // ═════════════════════════════════════════════
    // STEP 1: Generate the base song
    // ═════════════════════════════════════════════
    if (onProgress) onProgress('🎵 Step 1/4: Generating your song...');
    console.log('📝 Step 1: Generating base song...');
    const baseSongUrl = await generateTrackAudio(song, onProgress, savedGender);
    fallbackSongUrl = baseSongUrl;  // v33: save for fallback if cloning fails
    console.log('✅ Base song URL:', baseSongUrl.substring(0, 80));

    // ═════════════════════════════════════════════
    // STEP 2: Separate vocals from instrumental
    // Uses Kie.ai start/poll pattern to avoid Vercel timeout
    // ═════════════════════════════════════════════
    if (onProgress) onProgress('🎼 Step 2/4: Separating vocals from music...');
    console.log('🎼 Step 2: Separating stems...');
    
    let vocalsUrl = baseSongUrl;
    let instrumentalUrl: string | null = null;
    let stemUrls: { drums?: string; bass?: string; other?: string } | null = null;
    let vocalsBase64: string | null = null;
    let vocalsBase64Type: string | null = null;

    try {
      // PRIMARY: Kie.ai vocal separation (start/poll — no timeout issues)
      if (lastSongTaskId && lastSongAudioId) {
        console.log('   🎵 Using Kie.ai vocal separation (taskId:', lastSongTaskId, 'audioId:', lastSongAudioId, ')');
        
        const startResp = await fetch(`${API_BASE_URL}/api/start-stems`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: lastSongTaskId, audioId: lastSongAudioId }),
        });

        if (startResp.ok) {
          const startResult = await startResp.json();
          if (startResult.success && startResult.sepTaskId) {
            console.log('   ✅ Separation started, polling:', startResult.sepTaskId);
            
            // Poll for completion (from frontend — no timeout!)
            for (let poll = 0; poll < 60; poll++) {
              await new Promise(r => setTimeout(r, 2000));
              if (onProgress) {
                if (poll < 10) onProgress('🎼 Step 2/4: AI is separating vocals...');
                else if (poll < 30) onProgress('🎼 Step 2/4: Still separating — complex audio...');
                else onProgress('🎼 Step 2/4: Almost done separating...');
              }
              
              try {
                const checkResp = await fetch(`${API_BASE_URL}/api/check-stems?sepTaskId=${startResult.sepTaskId}`);
                if (checkResp.ok) {
                  const checkResult = await checkResp.json();
                  console.log(`   🔍 Stem poll ${poll}: ${checkResult.status}`);
                  
                  if (checkResult.ready) {
                    if (checkResult.vocalsUrl) vocalsUrl = checkResult.vocalsUrl;
                    if (checkResult.instrumentalUrl) instrumentalUrl = checkResult.instrumentalUrl;
                    console.log('   ✅ Kie.ai stems ready!');
                    console.log('      Vocals:', vocalsUrl?.substring(0, 80));
                    console.log('      Instrumental:', instrumentalUrl?.substring(0, 80));
                    break;
                  }
                  
                  if (checkResult.status === 'FAILED') {
                    console.warn('   ⚠️ Kie.ai separation failed:', checkResult.error);
                    break;
                  }
                }
              } catch (pollErr) {
                console.warn('   Poll error:', pollErr);
              }
            }
          }
        }
      }

      // FALLBACK: Old single-call approach (HuggingFace/Replicate)
      if (!instrumentalUrl) {
        console.log('   🔄 Kie.ai stems unavailable — trying HuggingFace/Replicate...');
        const stemResponse = await fetch(`${API_BASE_URL}/api/separate-stems`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ audioUrl: baseSongUrl }),
        });

        if (stemResponse.ok) {
          const stemResult = await stemResponse.json();
          if (stemResult.success) {
            if (stemResult.vocalsBase64) {
              vocalsBase64 = stemResult.vocalsBase64;
              vocalsBase64Type = stemResult.vocalsBase64Type || 'audio/wav';
              console.log('✅ Got vocals as base64');
            }
            if (stemResult.vocalsUrl) vocalsUrl = stemResult.vocalsUrl;
            instrumentalUrl = stemResult.instrumentalUrl;
            stemUrls = stemResult.stemUrls || null;
            console.log('✅ Fallback stems separated!');
          }
        }
      }
    } catch (stemErr) {
      console.warn('⚠️ Stem separation error — cloning full mix:', stemErr);
    }

    // ═════════════════════════════════════════════
    // STEP 3: Clone voice onto VOCALS ONLY
    // ═════════════════════════════════════════════
    const stemsWorked = vocalsBase64 || vocalsUrl !== baseSongUrl;
    if (stemsWorked) {
      if (onProgress) onProgress('🎤 Step 3/4: Cloning your voice onto isolated vocals...');
      console.log('🎤 Step 3: Cloning voice onto ISOLATED vocals (stems worked!) ✅');
    } else {
      if (onProgress) onProgress('🎤 Step 3/4: Cloning your voice onto the song...');
      console.log('⚠️ Step 3: Cloning onto FULL MIX (stems unavailable) — will mix with original song');
    }

    // v70 FIX: If we have vocalsBase64, upload to Uploadcare FIRST to avoid Vercel payload limit
    // v72 CRITICAL FIX: If upload fails, NEVER send vocalsBase64 to clone-voice — it will crash
    //   Vercel serverless functions have a ~4.5MB payload limit. Vocal tracks are typically 5-15MB.
    //   Sending base64 is guaranteed to fail. Fall back to URL-based approach instead.
    let finalVocalsUrl = vocalsUrl;
    let sendVocalsBase64: string | null = null;  // v72: Only set if upload confirmed impossible AND data is small
    
    if (vocalsBase64) {
      const vocalsBase64SizeKB = Math.round(vocalsBase64.length / 1024);
      console.log('📤 Uploading vocals (' + vocalsBase64SizeKB + ' KB) to avoid Vercel payload limit...');
      
      try {
        const uploadResp = await fetch(`${API_BASE_URL}/api/upload-audio`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: vocalsBase64,
            fileName: 'vocals-for-cloning.wav',
            contentType: vocalsBase64Type || 'audio/wav',
            forceHosted: true,
          }),
        });
        
        if (uploadResp.ok) {
          const uploadResult = await uploadResp.json();
          if (uploadResult.url && uploadResult.hosted) {
            finalVocalsUrl = uploadResult.url;
            console.log('✅ Vocals uploaded to hosted URL:', finalVocalsUrl?.substring(0, 80));
          } else if (uploadResult.url) {
            // Got a data URL back (not hosted) — can't use for Seed-VC
            console.warn('⚠️ Got data URL (not hosted) — Seed-VC needs a real URL');
            // v72: Only send base64 if it's small enough for Vercel (<3MB base64 ≈ <2.25MB raw)
            if (vocalsBase64SizeKB < 3000) {
              sendVocalsBase64 = vocalsBase64;
              console.log('   Will send as base64 (small enough: ' + vocalsBase64SizeKB + ' KB)');
            } else {
              console.log('   ⚠️ Too large for base64 (' + vocalsBase64SizeKB + ' KB) — using URL fallback');
            }
          }
        } else {
          console.warn('⚠️ Vocal upload failed (HTTP ' + uploadResp.status + ')');
          // v72: Don't try base64 — it'll crash clone-voice with payload too big
          if (vocalsBase64SizeKB < 3000) {
            sendVocalsBase64 = vocalsBase64;
          }
        }
      } catch (uploadErr) {
        console.warn('⚠️ Vocal upload error:', uploadErr);
        const vocalsBase64SizeKBFallback = Math.round((vocalsBase64?.length || 0) / 1024);
        if (vocalsBase64SizeKBFallback < 3000) {
          sendVocalsBase64 = vocalsBase64;
        }
      }
    }

    console.log('🎤 Sending clone request — songUrl:', finalVocalsUrl?.substring(0, 60) || 'NONE',
      '| songBase64:', sendVocalsBase64 ? Math.round(sendVocalsBase64.length / 1024) + 'KB' : 'NONE');

    const cloneResponse = await fetch(`${API_BASE_URL}/api/clone-voice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        songUrl: finalVocalsUrl,  // v72: always prefer URL
        songBase64: sendVocalsBase64,  // v72: only set if small enough for Vercel
        songBase64Type: sendVocalsBase64 ? (vocalsBase64Type || 'audio/wav') : null,
        voiceModelUrl: null,
        voiceSampleUrl: savedVoiceSampleUrl || null,
        referenceAudioBase64: savedVoiceBase64 || null,
        referenceAudioType: savedVoiceBase64Type || 'audio/wav',
        gender: savedGender,
        pitchShift: 0,  // Pitch handled real-time on audio element (avoids double-shift)
      }),
    });

    if (!cloneResponse.ok) {
      const error = await cloneResponse.json().catch(() => ({}));
      throw new Error(error.error || 'Voice cloning failed — please try again');
    }

    const cloneResult = await cloneResponse.json();
    
    if (!cloneResult.success || cloneResult.method === 'none' || cloneResult.method === 'error') {
      throw new Error(cloneResult.note || cloneResult.error || 'Voice cloning did not produce a result');
    }
    
    const clonedVocalsUrl = cloneResult.clonedAudioUrl || cloneResult.audioUrl;

    console.log('✅ Clone result:', cloneResult.method, '|', cloneResult.note || 'OK');
    console.log('   Cloned vocals URL:', clonedVocalsUrl?.substring(0, 80));

    if (cloneResult.method === 'seed-vc') {
      if (onProgress) onProgress('🎤 Voice cloned successfully with Seed-VC!');
    } else if (cloneResult.method === 'rvc-trained') {
      if (onProgress) onProgress('🎤 Voice cloned with your trained model!');
    }

    // ═════════════════════════════════════════════
    // STEP 4: Mix cloned vocals + instrumental
    // v13 FIX: Use stem mixing for CLEAN instrumental
    // ═════════════════════════════════════════════
    if (clonedVocalsUrl && clonedVocalsUrl !== vocalsUrl) {
      if (onProgress) onProgress('🎧 Step 4/4: Mixing your voice with the music...');
      console.log('🎧 Step 4: Mixing vocals + instrumental...');

      try {
        let mixedUrl: string;

        if (stemUrls && (stemUrls.drums || stemUrls.bass || stemUrls.other)) {
          // ════════════════════════════════════════════════════════
          // v13: Mix cloned vocals with individual instrumental stems
          // This gives a CLEAN result — no AI vocals bleeding through
          // ════════════════════════════════════════════════════════
          console.log('   🎛️ Using clean stem mixing (drums + bass + other + cloned vocals)');
          mixedUrl = await mixStemsTogether(clonedVocalsUrl, stemUrls);
        } else if (instrumentalUrl) {
          // v52: Clean 2-stem instrumental from HuggingFace Demucs
          // No AI singer here — balanced mix
          console.log('   🎛️ Using clean 2-track mixing (cloned vocals + clean instrumental)');
          mixedUrl = await mixAudioTracks(clonedVocalsUrl, instrumentalUrl, 1.0, 1.0);
        } else {
          // Stems unavailable — mix cloned vocals with ORIGINAL full song
          // HEAVILY reduce original volume so AI female singer is barely audible
          console.log('   🎛️ Stems unavailable — mixing cloned vocals with original (original at 0.15 to suppress AI singer)');
          mixedUrl = await mixAudioTracks(clonedVocalsUrl, baseSongUrl, 1.2, 0.15);
        }

        console.log('✅ Mix complete!');
        
        return mixedUrl;
      } catch (mixErr) {
        console.warn('⚠️ Mix failed, returning cloned vocals only:', mixErr);
        return clonedVocalsUrl;
      }
    }

    // No cloning happened or same URL — return the base song with music
    // v13 FIX: ALWAYS return a URL that has music, never just dry vocals
    return clonedVocalsUrl || baseSongUrl;

  } catch (error) {
    console.error('❌ Cloned track generation failed:', error);
    // v33: Return the base song URL instead of throwing — user still gets their song
    if (fallbackSongUrl) {
      console.log('🎵 Falling back to AI-generated song (no cloning)');
      if (onProgress) onProgress('🎵 Your song is ready! (Voice cloning unavailable — playing AI version)');
      return fallbackSongUrl;
    }
    throw error;
  }
}

/**
 * v73: Industry-standard vocal reverb settings (from AICoverGen/VoiceCraftAI)
 * Makes cloned vocals sound more natural and less flat/robotic
 */
const VOCAL_REVERB = {
  size: 0.15,       // Room size (0-1) — 0.15 = small room, subtle
  wetness: 0.2,     // Reverb level (0-1) — 20% wet signal
  dryness: 0.8,     // Dry level (0-1) — 80% original signal
  damping: 0.7,     // High-freq absorption (0-1) — warmer, natural sound
  decayTime: 1.5,   // Reverb tail length in seconds
};

/**
 * Generate a synthetic impulse response for convolution reverb
 * Simulates a room's acoustic properties
 */
function generateImpulseResponse(ctx: OfflineAudioContext, duration: number, damping: number): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.ceil(duration * sampleRate);
  const impulse = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const channelData = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      // Exponential decay with damping (high freq absorption)
      const t = i / sampleRate;
      const decay = Math.exp(-t / (duration * 0.4));
      // Apply damping: reduce high frequencies over time
      const dampingFactor = 1 - (damping * (i / length));
      // Random noise shaped by decay envelope
      channelData[i] = (Math.random() * 2 - 1) * decay * Math.max(0, dampingFactor);
    }
  }
  return impulse;
}

/**
 * Apply reverb to an AudioBuffer (vocals) using ConvolverNode
 * Returns a new AudioBuffer with wet/dry mixed reverb applied
 */
async function applyVocalReverb(inputBuffer: AudioBuffer): Promise<AudioBuffer> {
  console.log('   🎙️ Applying vocal reverb (industry standard: size=0.15, wet=0.2, dry=0.8)');
  
  const sampleRate = inputBuffer.sampleRate;
  const totalSamples = inputBuffer.length + Math.ceil(VOCAL_REVERB.decayTime * sampleRate);
  const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

  // Generate impulse response for the reverb
  const impulseResponse = generateImpulseResponse(offlineCtx, VOCAL_REVERB.decayTime * VOCAL_REVERB.size * 10, VOCAL_REVERB.damping);

  // Source
  const source = offlineCtx.createBufferSource();
  source.buffer = inputBuffer;

  // Dry path (original signal)
  const dryGain = offlineCtx.createGain();
  dryGain.gain.value = VOCAL_REVERB.dryness;

  // Wet path (reverb signal)
  const convolver = offlineCtx.createConvolver();
  convolver.buffer = impulseResponse;
  const wetGain = offlineCtx.createGain();
  wetGain.gain.value = VOCAL_REVERB.wetness;

  // Connect: source → dry path → destination
  source.connect(dryGain);
  dryGain.connect(offlineCtx.destination);

  // Connect: source → convolver → wet path → destination
  source.connect(convolver);
  convolver.connect(wetGain);
  wetGain.connect(offlineCtx.destination);

  source.start(0);
  const rendered = await offlineCtx.startRendering();
  
  // Trim to original length (remove reverb tail for clean mixing)
  const trimmedCtx = new OfflineAudioContext(2, inputBuffer.length, sampleRate);
  const trimSource = trimmedCtx.createBufferSource();
  trimSource.buffer = rendered;
  trimSource.connect(trimmedCtx.destination);
  trimSource.start(0);
  const trimmed = await trimmedCtx.startRendering();

  console.log('   ✅ Reverb applied — vocals should sound more natural and present');
  return trimmed;
}

/**
 * v13 NEW: Mix cloned vocals with individual stems (drums, bass, other)
 * v48: Removed all original vocal blending — ONLY cloned voice + instruments
 * v73: Added industry-standard reverb to cloned vocals
 */
async function mixStemsTogether(
  clonedVocalsUrl: string,
  stemUrls: { drums?: string; bass?: string; other?: string },
): Promise<string> {
  console.log('🎛️ Mixing stems: cloned vocals (with reverb) + drums + bass + other');

  // Collect all URLs to download
  const urls: { url: string; gain: number; label: string }[] = [
    { url: clonedVocalsUrl, gain: 1.0, label: 'cloned vocals (lead — v73 neutral mix)' },
  ];
  
  if (stemUrls.drums) urls.push({ url: stemUrls.drums, gain: 1.0, label: 'drums' });
  if (stemUrls.bass) urls.push({ url: stemUrls.bass, gain: 1.0, label: 'bass' });
  if (stemUrls.other) urls.push({ url: stemUrls.other, gain: 1.0, label: 'other (v73: neutral — industry standard)' });

  console.log('   Downloading', urls.length, 'tracks...');

  // Download all tracks
  const responses = await Promise.all(
    urls.map(async ({ url, label }) => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`${label}: HTTP ${resp.status}`);
        return await resp.arrayBuffer();
      } catch (e) {
        console.warn(`   ⚠️ Failed to download ${label}:`, e);
        return null;
      }
    })
  );

  // Decode all audio buffers
  const audioContext = new AudioContext({ sampleRate: 44100 });
  const decodedBuffers: { buffer: AudioBuffer; gain: number; label: string }[] = [];

  for (let i = 0; i < responses.length; i++) {
    if (!responses[i]) continue;
    try {
      let buffer = await audioContext.decodeAudioData(responses[i]!.slice(0));
      
      // v73: Apply reverb to cloned vocals (first track only)
      if (i === 0) {
        try {
          buffer = await applyVocalReverb(buffer);
        } catch (reverbErr) {
          console.warn('   ⚠️ Reverb failed, using dry vocals:', reverbErr);
        }
      }
      
      decodedBuffers.push({ buffer, gain: urls[i].gain, label: urls[i].label });
      console.log(`   ✅ Decoded ${urls[i].label}: ${buffer.duration.toFixed(1)}s`);
    } catch (e) {
      console.warn(`   ⚠️ Failed to decode ${urls[i].label}:`, e);
    }
  }

  if (decodedBuffers.length === 0) {
    throw new Error('No audio tracks could be decoded');
  }

  // Find the longest duration
  const maxDuration = Math.max(...decodedBuffers.map(d => d.buffer.duration));
  const sampleRate = 44100;
  const totalSamples = Math.ceil(maxDuration * sampleRate);

  // Create offline context for rendering
  const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

  // Add each track with its gain
  for (const { buffer, gain, label } of decodedBuffers) {
    const source = offlineCtx.createBufferSource();
    source.buffer = buffer;
    const gainNode = offlineCtx.createGain();
    gainNode.gain.value = gain;
    source.connect(gainNode);
    gainNode.connect(offlineCtx.destination);
    source.start(0);
    console.log(`   🔊 Added ${label} at gain ${gain}`);
  }

  // Render the mix
  const renderedBuffer = await offlineCtx.startRendering();
  audioContext.close();

  // Convert to WAV blob
  const wavBlob = audioBufferToWav(renderedBuffer);
  const blobUrl = URL.createObjectURL(wavBlob);
  
  console.log('✅ Stem mix complete (with vocal reverb)! Duration:', maxDuration.toFixed(1), 's');
  return blobUrl;
}

/**
 * Mix two audio tracks together using Web Audio API
 * v73: Added industry-standard reverb to cloned vocals
 */
async function mixAudioTracks(vocalsUrl: string, instrumentalUrl: string, vocalGain = 1.0, instGainVal = 1.0): Promise<string> {
  console.log('🎛️ Mixing audio tracks (2-track with reverb) — vocals:', vocalGain, 'inst:', instGainVal);

  const [vocalsResp, instResp] = await Promise.all([
    fetch(vocalsUrl),
    fetch(instrumentalUrl),
  ]);

  if (!vocalsResp.ok) throw new Error('Failed to download cloned vocals');
  if (!instResp.ok) throw new Error('Failed to download instrumental');

  const [vocalsBuffer, instBuffer] = await Promise.all([
    vocalsResp.arrayBuffer(),
    instResp.arrayBuffer(),
  ]);

  const audioContext = new AudioContext({ sampleRate: 44100 });
  
  let vocalsAudio = await audioContext.decodeAudioData(vocalsBuffer.slice(0));
  const instAudio = await audioContext.decodeAudioData(instBuffer.slice(0));

  // v73: Apply reverb to cloned vocals before mixing
  try {
    vocalsAudio = await applyVocalReverb(vocalsAudio);
  } catch (reverbErr) {
    console.warn('   ⚠️ Reverb failed, using dry vocals:', reverbErr);
  }

  const duration = Math.max(vocalsAudio.duration, instAudio.duration);
  const sampleRate = 44100;
  const totalSamples = Math.ceil(duration * sampleRate);

  const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

  // v52: Use configurable gains
  const vocalsSource = offlineCtx.createBufferSource();
  vocalsSource.buffer = vocalsAudio;
  const vocalsGain = offlineCtx.createGain();
  vocalsGain.gain.value = vocalGain;
  vocalsSource.connect(vocalsGain);
  vocalsGain.connect(offlineCtx.destination);
  vocalsSource.start(0);

  const instSource = offlineCtx.createBufferSource();
  instSource.buffer = instAudio;
  const instGain = offlineCtx.createGain();
  instGain.gain.value = instGainVal;
  instSource.connect(instGain);
  instGain.connect(offlineCtx.destination);
  instSource.start(0);

  const renderedBuffer = await offlineCtx.startRendering();
  audioContext.close();

  const wavBlob = audioBufferToWav(renderedBuffer);
  const blobUrl = URL.createObjectURL(wavBlob);
  
  console.log('✅ Audio mixed! Duration:', duration.toFixed(1), 's');
  return blobUrl;
}

/**
 * Generate a full AI song with vocals using Kie.ai (Suno V5)
 */
export async function generateFullSong(
  lyrics: string,
  style: string,
  _duration: number = 60,
  onProgress?: (status: string) => void,
  vocalGender: string = 'f'
): Promise<string> {
  console.log('🎵 Generating full song with AI vocals...');
  
  try {
    if (onProgress) onProgress('Starting AI song generation...');
    
    const startResponse = await fetch(`${API_BASE_URL}/api/start-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        lyrics, 
        style: style || 'pop, professional vocals, high quality',
        title: 'StarPrep Song',
        vocalGender: vocalGender,
      }),
    });

    if (!startResponse.ok) {
      const error = await startResponse.json().catch(() => ({}));
      throw new Error(error.error || 'Song generation failed');
    }

    const startResult = await startResponse.json();
    
    if (!startResult.success || !startResult.taskId) {
      throw new Error(startResult.error || 'Failed to start generation');
    }

    console.log('✅ Full song started, taskId:', startResult.taskId);
    
    const audioUrl = await pollForSong(startResult.taskId, onProgress);
    
    return audioUrl;
  } catch (error) {
    console.error('❌ Full song generation failed:', error);
    throw error;
  }
}

/**
 * Separate vocals from instrumentals for karaoke mode
 */
export async function separateStems(audioUrl: string): Promise<{ vocalsUrl: string; instrumentalUrl: string }> {
  console.log('🎵 Separating stems for karaoke...');
  
  try {
    const response = await fetch(`${API_BASE_URL}/api/separate-stems`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioUrl }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'Stem separation failed');
    }

    const result = await response.json();
    console.log('✅ Stems separated!');
    
    return {
      vocalsUrl: result.vocalsUrl,
      instrumentalUrl: result.instrumentalUrl,
    };
  } catch (error) {
    console.error('❌ Stem separation failed:', error);
    throw error;
  }
}
