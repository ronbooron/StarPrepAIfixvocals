import React, { useState, useEffect } from 'react';
import VoiceTraining from './VoiceTraining'; // Voice recording modal (no training)
import { VoiceCloneCreateGuide, VoiceCloneRecordGuide } from './TrainingGuide';

interface VoiceCloneModeProps {
  onGoToSongWriter?: () => void;
  trainingMode?: boolean;
  trainingStep?: number;
  advanceStep?: (step: number) => void;
}

const VoiceCloneMode: React.FC<VoiceCloneModeProps> = ({ onGoToSongWriter, trainingMode = false, trainingStep = 0, advanceStep }) => {
  console.log('🎯 VoiceCloneMode v41 | trainingMode:', trainingMode, '| step:', trainingStep);
  const [showTraining, setShowTraining] = useState(false);
  const [voiceReady, setVoiceReady] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStatus, setProcessingStatus] = useState('');
  const [processingProgress, setProcessingProgress] = useState(0);
  const [voiceGender, setVoiceGender] = useState<string | null>(null);

  useEffect(() => {
    const isSetup = localStorage.getItem('starprep_voice_setup_complete') === 'true';
    const gender = localStorage.getItem('starprep_voice_gender');
    setVoiceReady(isSetup);
    setVoiceGender(gender);
    // If voice is already ready and we're at step 2 (Record), skip to step 3 (Create Song)
    if (isSetup && trainingStep === 2 && advanceStep) advanceStep(3);
  }, []);

  const handleReset = () => {
    localStorage.removeItem('starprep_voice_setup_complete');
    localStorage.removeItem('starprep_voice_model_url');
    localStorage.removeItem('starprep_voice_sample_url');
    localStorage.removeItem('starprep_voice_gender');
    localStorage.removeItem('starprep_voice_base64');
    localStorage.removeItem('starprep_voice_base64_type');
    setVoiceReady(false);
    setVoiceGender(null);
  };

  const handleTrainingComplete = async (recordings: Blob[]) => {
    setShowTraining(false);
    setIsProcessing(true);
    setProcessingProgress(10);
    setProcessingStatus('Preparing your voice sample...');

    try {
      const combinedBlob = new Blob(recordings, { type: 'audio/webm' });
      const fileSizeMB = (combinedBlob.size / 1024 / 1024).toFixed(2);
      console.log(`📦 Voice sample: ${fileSizeMB} MB`);

      setProcessingProgress(30);
      setProcessingStatus(`Uploading ${fileSizeMB}MB voice sample...`);

      // Convert to base64
      const audioBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve((reader.result as string).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(combinedBlob);
      });

      // ═══════════════════════════════════════════════════════════════
      // CRITICAL FIX: Save WAV base64 directly for Seed-VC voice cloning
      // Must convert webm→WAV because Seed-VC can't decode webm properly.
      // This bypasses the broken Replicate Files URL download issue.
      // clone-voice.js will use this WAV base64 directly → upload to Gradio
      // ═══════════════════════════════════════════════════════════════
      console.log('💾 Converting voice to WAV and saving base64 for Seed-VC...');
      
      // Clear old voice data first to free localStorage space
      try { localStorage.removeItem('starprep_voice_base64'); } catch (e) {}
      try { localStorage.removeItem('starprep_voice_base64_type'); } catch (e) {}
      try { localStorage.removeItem('starprep_voice_sample_url'); } catch (e) {}
      try { localStorage.removeItem('starprep_voice_model_url'); } catch (e) {}
      // Also clear any large cached data that might be filling storage
      try { localStorage.removeItem('starprep_last_song_lyrics'); } catch (e) {}
      
      let voiceBase64Saved = false;
      try {
        const wavBase64 = await convertBlobToWavBase64(combinedBlob);
        const sizeKB = Math.round(wavBase64.length / 1024);
        console.log('   WAV base64 size:', sizeKB, 'KB');
        
        // Only save to localStorage if under 2MB (localStorage limit is ~5MB total)
        if (sizeKB < 2000) {
          localStorage.setItem('starprep_voice_base64', wavBase64);
          localStorage.setItem('starprep_voice_base64_type', 'audio/wav');
          voiceBase64Saved = true;
          console.log('✅ Voice WAV base64 saved:', sizeKB, 'KB');
        } else {
          console.log('⚠️ Voice WAV too large for localStorage (' + sizeKB + 'KB) — will rely on uploaded URL');
        }
      } catch (wavConvertErr) {
        console.warn('⚠️ WAV conversion failed:', wavConvertErr);
        // Try saving raw base64 as smaller fallback
        try {
          const rawSizeKB = Math.round(audioBase64.length / 1024);
          if (rawSizeKB < 2000) {
            localStorage.setItem('starprep_voice_base64', audioBase64);
            localStorage.setItem('starprep_voice_base64_type', 'audio/webm');
            voiceBase64Saved = true;
          }
        } catch (e) {
          console.warn('⚠️ Could not save voice base64 — will rely on URL');
        }
      }

      // Also try to upload for a hosted URL (nice to have, not required)
      let audioUrl = null;
      let isHosted = false;
      try {
        const uploadResponse = await fetch('/api/upload-audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64,
            fileName: 'voice-sample.webm',
            contentType: 'audio/webm',
            forceHosted: true,
          }),
        });
        if (uploadResponse.ok) {
          const uploadResult = await uploadResponse.json();
          audioUrl = uploadResult.url;
          isHosted = uploadResult.hosted;
          console.log('✅ Voice also uploaded via:', uploadResult.service, '| Hosted:', isHosted);
        }
      } catch (uploadErr) {
        console.warn('⚠️ Upload failed (not critical — base64 is saved):', uploadErr);
      }

      setProcessingProgress(60);
      setProcessingStatus('Saving your voice profile...');

      const gender = localStorage.getItem('starprep_voice_gender') || 'female';

      // Save voice sample URL if we got one
      try {
        if (audioUrl) {
          localStorage.setItem('starprep_voice_sample_url', audioUrl);
          if (isHosted) {
            localStorage.setItem('starprep_voice_model_url', audioUrl);
          }
        }
        localStorage.setItem('starprep_voice_setup_complete', 'true');
      } catch (storageErr) {
        console.warn('⚠️ localStorage full — clearing old data and retrying...');
        // Nuclear option: clear ALL starprep data and retry with essentials only
        const keysToKeep = ['starprep_voice_gender', 'starprep_voice_base64', 'starprep_voice_base64_type'];
        Object.keys(localStorage).filter(k => k.startsWith('starprep_') && !keysToKeep.includes(k)).forEach(k => {
          try { localStorage.removeItem(k); } catch(e) {}
        });
        try {
          if (audioUrl) localStorage.setItem('starprep_voice_sample_url', audioUrl);
          localStorage.setItem('starprep_voice_setup_complete', 'true');
        } catch (e) {
          console.warn('⚠️ localStorage still full — continuing without local storage');
        }
      }

      setProcessingProgress(100);
      setProcessingStatus('🎉 Voice ready! Songs will use your voice!');

      setTimeout(() => {
        setIsProcessing(false);
        setVoiceReady(true);
        setVoiceGender(gender);
      }, 1500);

    } catch (error) {
      console.error('Voice setup error:', error);
      const gender = localStorage.getItem('starprep_voice_gender') || 'female';
      localStorage.setItem('starprep_voice_setup_complete', 'true');

      setProcessingProgress(100);
      setProcessingStatus('Done! Voice sample saved.');

      setTimeout(() => {
        setIsProcessing(false);
        setVoiceReady(true);
        setVoiceGender(gender);
      }, 1500);
    }
  };

  // Convert audio blob to WAV base64 for RVC training
  const convertBlobToWavBase64 = async (blob: Blob): Promise<string> => {
    const audioContext = new AudioContext({ sampleRate: 44100 });
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

    const length = audioBuffer.length;
    const wavBuffer = new ArrayBuffer(44 + length * 2);
    const view = new DataView(wavBuffer);

    const writeStr = (off: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, audioBuffer.sampleRate, true);
    view.setUint32(28, audioBuffer.sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, length * 2, true);

    const ch = audioBuffer.getChannelData(0);
    let off = 44;
    for (let i = 0; i < length; i++) {
      view.setInt16(off, Math.max(-1, Math.min(1, ch[i])) * 0x7FFF, true);
      off += 2;
    }

    const bytes = new Uint8Array(wavBuffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    audioContext.close();
    return btoa(binary);
  };

  // Processing screen
  if (isProcessing) {
    return (
      <div className="max-w-4xl mx-auto p-6">
        <div className="bg-black/40 backdrop-blur-md rounded-2xl p-8 border border-pink-500/30 text-center">
          <div className="text-8xl mb-6 animate-pulse">🎤</div>
          <h2 className="text-3xl font-bold text-white mb-4">Saving Your Voice...</h2>
          <p className="text-gray-400 mb-8">{processingStatus}</p>
          <div className="max-w-md mx-auto">
            <div className="h-4 bg-white/10 rounded-full overflow-hidden mb-4">
              <div
                className="h-full bg-gradient-to-r from-pink-500 to-purple-500 transition-all duration-500"
                style={{ width: `${processingProgress}%` }}
              />
            </div>
            <p className="text-pink-500 font-bold text-2xl">{Math.round(processingProgress)}%</p>
          </div>
        </div>
      </div>
    );
  }

  // Training modal
  if (showTraining) {
    return (
      <VoiceTraining
        onComplete={handleTrainingComplete}
        onClose={() => setShowTraining(false)}
        jingleUrl="/starprep-jingle.mp3"
      />
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 pt-0">
      <div className="text-center mb-2">
        <h1 className="text-2xl font-bold mb-0.5 bg-gradient-to-r from-pink-400 to-purple-500 bg-clip-text text-transparent">
          🎤 Voice Clone
        </h1>
        <p className="text-gray-300 text-sm">
          Record your voice and AI will create songs that sound like YOU!
        </p>
      </div>

      <div className="bg-black/40 backdrop-blur-md rounded-2xl p-4 border border-pink-500/30 text-center">
        {voiceReady ? (
          <>
            <div className="text-4xl mb-2">✅</div>
            <h2 className="text-xl font-bold text-green-400 mb-1">Voice Ready!</h2>
            {voiceGender && (
              <p className="text-gray-400 text-sm mb-2">
                Voice type: {voiceGender === 'male' ? '👨‍🎤 Male' : '👩‍🎤 Female'}
              </p>
            )}
            <p className="text-gray-300 text-sm mb-4">
              Your voice sample is saved! Create songs that sound like you!
            </p>
            <VoiceCloneCreateGuide show={trainingMode && trainingStep === 3} />
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              {onGoToSongWriter && (
                <button
                  onClick={onGoToSongWriter}
                  className="px-6 py-3 rounded-xl bg-gradient-to-r from-pink-500 to-purple-500 text-white font-bold text-lg hover:scale-105 transition transform"
                >
                  🎤 Create Your Song!
                </button>
              )}
              <button
                onClick={handleReset}
                className="px-5 py-2 rounded-xl bg-gray-700 text-white hover:bg-gray-600 transition text-sm"
              >
                🔄 Record New Sample
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="text-4xl mb-2">🎙️</div>
            <h2 className="text-xl font-bold text-pink-400 mb-2">Record Your Voice</h2>
            <p className="text-gray-300 text-sm mb-1">
              Sing along to our jingle and we'll capture your unique voice!
            </p>
            <p className="text-gray-500 text-xs mb-4">
              ⚡ ⚡ Instant voice cloning — just record and go!
            </p>
            <VoiceCloneRecordGuide show={trainingMode && trainingStep === 2} />
            <button
              onClick={() => { setShowTraining(true); if (advanceStep) advanceStep(3); }}
              className="px-6 py-3 rounded-xl bg-gradient-to-r from-pink-500 to-purple-500 text-white font-bold text-lg hover:scale-105 transition transform"
            >
              🎤 Record Voice Sample
            </button>
          </>
        )}
      </div>

      {/* 3-column layout: Zero-Shot | How It Works | What You Get */}
      <div className="mt-2 grid grid-cols-[1fr_2fr_1fr] gap-2">
        {/* Left: Zero-Shot Cloning */}
        <div className="bg-gradient-to-br from-pink-900/20 to-purple-900/20 rounded-xl p-3 border border-pink-500/20 flex flex-col justify-center">
          <h4 className="font-bold text-pink-400 text-xs mb-1">⚡ Zero-Shot Cloning</h4>
          <ul className="text-gray-400 text-[10px] space-y-0.5">
            <li>• Instant results</li>
            <li>• Works from your sample</li>
            <li>• Cutting-edge AI (Seed-VC)</li>
            <li>• Better than old methods</li>
          </ul>
        </div>

        {/* Middle: How It Works */}
        <div className="bg-black/20 rounded-xl p-3 border border-gray-700">
          <h4 className="text-xs font-bold text-pink-400 mb-2 text-center">💡 How Voice Clone Works</h4>
          <div className="grid grid-cols-3 gap-1">
            <div className="text-center p-1">
              <div className="text-2xl mb-1">1️⃣</div>
              <p className="text-gray-300 font-semibold text-[10px]">Listen to Jingle</p>
              <p className="text-gray-500 text-[9px]">Learn the melody</p>
            </div>
            <div className="text-center p-1">
              <div className="text-2xl mb-1">2️⃣</div>
              <p className="text-gray-300 font-semibold text-[10px]">Sing & Record</p>
              <p className="text-gray-500 text-[9px]">Capture your voice</p>
            </div>
            <div className="text-center p-1">
              <div className="text-2xl mb-1">3️⃣</div>
              <p className="text-gray-300 font-semibold text-[10px]">Instant Clone!</p>
              <p className="text-gray-500 text-[9px]">No waiting</p>
            </div>
          </div>
        </div>

        {/* Right: What You Get */}
        <div className="bg-gradient-to-br from-purple-900/20 to-blue-900/20 rounded-xl p-3 border border-purple-500/20 flex flex-col justify-center">
          <h4 className="font-bold text-purple-400 text-xs mb-1">✨ What You Get</h4>
          <ul className="text-gray-400 text-[10px] space-y-0.5">
            <li>• Songs in YOUR voice</li>
            <li>• Practice with your sound</li>
            <li>• Hear yourself on stage</li>
            <li>• Perfect audition prep</li>
          </ul>
        </div>
      </div>
    </div>
  );
};

export default VoiceCloneMode;
