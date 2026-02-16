// api/start-song.js — Kick off song generation via Kie.ai
// Uses process.env.KIE_API_KEY (set in Vercel dashboard)
// v19: Rich genre-specific style tags for better Suno V5 output

// Genre → rich Suno V5 metatag mapping
// v24: Added Backing Vocals, Harmonies, Ad-libs to all genres so Suno bakes them into production
// This matters because voice cloning replaces lead vocals — harmonies need to be in the instrumental side
const GENRE_STYLES = {
  pop: 'Pop, Catchy Hook, Upbeat, Polished Vocals, Bright Synths, Driving Beat, Emotional, Radio-Ready Production, Crisp Percussion, Layered Harmonies, Backing Vocals, Vocal Ad-libs, Modern Pop, Top 40',
  rock: 'Rock, Electric Guitar Riffs, Driving Drums, Powerful Vocals, Energetic, Raw, Stadium Anthem, Distortion, Power Chords, Dynamic Build, Arena Rock, Guitar Solo, Backing Vocals, Gang Vocals',
  'r&b': 'R&B, Smooth Groove, Soulful Vocals, Neo-Soul, Warm Sub Bass, Sultry, Melodic Runs, Lush Vocal Harmonies, Backing Vocals, Vocal Stacks, Ad-libs, Slow Jam, Intimate, Silk-Smooth Production, 808 Kick, Reverb Vocals, Sensual, Late Night Vibes, Contemporary R&B',
  rnb: 'R&B, Smooth Groove, Soulful Vocals, Neo-Soul, Warm Sub Bass, Sultry, Melodic Runs, Lush Vocal Harmonies, Backing Vocals, Vocal Stacks, Ad-libs, Slow Jam, Intimate, Silk-Smooth Production, 808 Kick, Reverb Vocals, Sensual, Late Night Vibes, Contemporary R&B',
  hiphop: 'Hip-Hop, Trap Beat, 808 Bass, Confident Delivery, Hard-Hitting, Rhythmic Flow, Dark, Atmospheric, Hi-Hats, Snare Rolls, Modern Trap, Bouncy, Ad-libs, Backing Vocals, Vocal Chants',
  'hip-hop': 'Hip-Hop, Trap Beat, 808 Bass, Confident Delivery, Hard-Hitting, Rhythmic Flow, Dark, Atmospheric, Hi-Hats, Snare Rolls, Modern Trap, Bouncy, Ad-libs, Backing Vocals, Vocal Chants',
  rap: 'Rap, Aggressive Flow, 808 Bass, Trap Hi-Hats, Hard-Hitting, Rhythmic, Confident, Street, Fast Bars, Punchy Kick, Ad-libs, Hype Vocals',
  country: 'Country, Acoustic Guitar, Warm Vocals, Storytelling, Twangy, Heartfelt, Nashville Sound, Steel Guitar, Fiddle, Authentic, Americana, Vocal Harmonies, Backing Vocals',
  jazz: 'Jazz, Smooth Jazz, Saxophone Solo, Piano Chords, Walking Bass, Improvisation, Warm, Late Night, Sophisticated, Swing, Brass Section, Vocal Harmonies, Scat Vocals',
  electronic: 'Electronic, EDM, Synthesizer, Drop, Build-Up, Euphoric, Dance, Pulsing Bass, Festival, Side-Chain Compression, Arpeggiator, Vocal Chops, Backing Vocals',
  edm: 'Electronic, EDM, Big Room, Festival, Euphoric Drop, Synthesizer, Dance, High Energy, Build-Up, Bass Drop, Vocal Chops, Backing Vocals',
  soul: 'Soul, Gospel Influence, Powerful Vocals, Emotional, Warm, Organ, Horns, Vintage, Passionate, Motown, Vocal Runs, Rich Arrangement, Backing Vocals, Vocal Harmonies, Call and Response',
  funk: 'Funk, Groovy, Slap Bass, Wah Guitar, Tight Drums, Danceable, Syncopated, Brass Section, Clavinet, Rhythmic, Backing Vocals, Vocal Ad-libs',
  latin: 'Latin, Reggaeton, Tropical, Percussion, Sensual, Rhythmic, Brass, Dance, Passionate, Dembow Beat, Backing Vocals, Vocal Chants',
  indie: 'Indie, Alternative, Dreamy, Lo-Fi, Authentic Vocals, Reverb, Atmospheric, Intimate, Vulnerable, Shoegaze, Layered Vocals, Vocal Harmonies',
  classical: 'Classical, Orchestral, Strings, Piano, Cinematic, Emotional, Grand, Dynamic, Sweeping, Symphony, Choir, Vocal Harmonies',
  blues: 'Blues, Electric Guitar, Soulful, Gritty Vocals, 12-Bar, Expressive, Raw, Emotional Bends, Harmonica, Backing Vocals, Call and Response',
  reggae: 'Reggae, Offbeat, Island Vibes, Warm Bass, Laid Back, Groovy, Positive, Ska Influence, Dub, Backing Vocals, Vocal Harmonies',
  metal: 'Metal, Heavy, Double Bass Drums, Distorted Guitar, Powerful Vocals, Aggressive, Epic, Intense, Breakdown, Gang Vocals, Backing Vocals',
  ballad: 'Ballad, Piano, Emotional, Powerful Vocals, Slow Build, Heartfelt, Orchestral Strings, Intimate, Sweeping Crescendo, Tender, Backing Vocals, Lush Harmonies',
  gospel: 'Gospel, Choir, Uplifting, Powerful Vocals, Organ, Inspirational, Spiritual, Harmonies, Joyful, Call and Response, Backing Vocals, Vocal Stacks',
  disco: 'Disco, Funky, Four-on-the-Floor, Strings, Groovy Bass, Dance, Retro, Shimmering, Euphoric, Studio 54, Backing Vocals, Vocal Harmonies',
};

const GENRE_NEGATIVE_TAGS = {
  pop: 'Heavy Metal, Screaming, Death Growl, Distortion',
  rock: 'Soft, Gentle, Lo-Fi, Whisper',
  'r&b': 'Heavy Metal, Punk, Screaming, Country Twang',
  rnb: 'Heavy Metal, Punk, Screaming, Country Twang',
  hiphop: 'Country, Acoustic, Folk, Classical',
  'hip-hop': 'Country, Acoustic, Folk, Classical',
  rap: 'Country, Folk, Classical, Gentle',
  country: 'EDM, Trap, Distortion, Screaming',
  jazz: 'Heavy Metal, EDM, Screaming, Distortion',
  electronic: 'Acoustic, Country, Folk, Unplugged',
  ballad: 'Fast, Aggressive, Screaming, Trap',
  default: 'Mumbling, Off-Key, Monotone, Low Quality',
};

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const KIE_API_KEY = process.env.KIE_API_KEY;
  if (!KIE_API_KEY) {
    return res.status(500).json({ error: 'KIE_API_KEY not configured in Vercel environment variables' });
  }

  try {
    const {
      prompt, lyrics, style = 'Pop', title = 'StarPrep Song',
      instrumental = false, vocalGender = 'f',
    } = req.body;

    if (!prompt && !lyrics) return res.status(400).json({ error: 'Prompt or lyrics required' });

    console.log('🎵 Starting Kie.ai generation...');
    console.log('   Lyrics:', (lyrics || prompt || '').substring(0, 80) + '...');

    let finalLyrics = (lyrics || prompt || '').substring(0, 4900);
    console.log('   Lyrics length:', finalLyrics.length, 'chars');

    // v27: Detect if lyrics are just the user's raw words or a theme prompt
    // If so, let Kie write its own creative lyrics instead of singing repetitive templates
    const isRawUserInput = (finalLyrics.trim().length < 100 && !finalLyrics.includes('[Verse') && !finalLyrics.includes('[Chorus'))
      || finalLyrics.startsWith('Write a creative');  // Theme prompt from fallback lyrics generator
    const useCustomMode = !isRawUserInput;
    
    if (isRawUserInput) {
      // If it's already a theme prompt, use as-is. Otherwise wrap it.
      if (!finalLyrics.startsWith('Write a creative')) {
        finalLyrics = `Write a creative ${style} song inspired by the theme: "${finalLyrics.trim()}". Make it a complete, original song with verses, chorus, and bridge. The theme should be woven throughout naturally, not just repeated.`;
      }
      console.log('   🎨 Theme prompt detected — letting Kie write creative lyrics');
    }

    // Enrich style with genre-specific metatags
    var genreKey = (style || 'pop').toLowerCase().replace(/[^a-z&-]/g, '').trim();
    var richStyle = GENRE_STYLES[genreKey] || GENRE_STYLES['pop'];
    var negativeTags = GENRE_NEGATIVE_TAGS[genreKey] || GENRE_NEGATIVE_TAGS['default'];

    console.log('   Genre key:', genreKey);
    console.log('   Rich style:', richStyle);
    console.log('   Negative tags:', negativeTags);

    const generateBody = {
      model: 'V5',
      customMode: useCustomMode,  // v27: false when raw user input, lets Kie write creative lyrics
      instrumental,
      style: richStyle,
      title,
      prompt: finalLyrics,
      negativeTags: negativeTags,
      styleWeight: 0.85,       // v21: Push genre style adherence (0-1, higher = stronger genre)
      callBackUrl: 'https://httpbin.org/post',
    };
    if (!instrumental && vocalGender) generateBody.vocalGender = vocalGender;

    console.log('   📦 Full request body:', JSON.stringify(generateBody).substring(0, 300));

    const r = await fetch('https://api.kie.ai/api/v1/generate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${KIE_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(generateBody),
    });

    const result = await r.json();
    console.log('   Response code:', result.code, '| msg:', result.msg);

    if (!r.ok || result.code !== 200) {
      throw new Error(`Kie.ai: ${result.msg || JSON.stringify(result)}`);
    }

    const taskId = result.data?.taskId || result.taskId;
    if (!taskId) throw new Error('No task ID returned from Kie.ai');

    console.log('   ✅ Task started:', taskId);
    return res.status(200).json({ success: true, taskId, status: 'PROCESSING' });
  } catch (error) {
    console.error('❌ start-song error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};
