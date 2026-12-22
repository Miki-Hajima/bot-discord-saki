// music.js
import { spawn } from 'node:child_process';
import { Shoukaku, Connectors } from 'shoukaku';
import { Events, PermissionsBitField } from 'discord.js';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
} from '@discordjs/voice';

const queues = new Map();
const localQueues = new Map();
const leaveTimers = new Map();
let shoukaku = null;
let voiceEventsRegistered = false;

const MUSIC_COMMANDS = new Set([
  'play',
  'p',
  'skip',
  's',
  'stop',
  'leave',
  'queue',
  'q',
  'voicecheck',
  'เช็กเสียง',
]);

function getNodes() {
  return [
    {
      name: 'main-node',
      url: `${process.env.LAVALINK_HOST || '127.0.0.1'}:${process.env.LAVALINK_PORT || '2333'}`,
      auth: process.env.LAVALINK_PASSWORD || 'youshallnotpass',
      secure: process.env.LAVALINK_SECURE === 'true',
    },
  ];
}

function clearLeaveTimer(guildId) {
  const timer = leaveTimers.get(guildId);
  if (timer) {
    clearTimeout(timer);
    leaveTimers.delete(guildId);
  }
}

function isConnectionUsable(connection) {
  if (!connection) return false;
  const status = connection.state?.status;
  return status !== VoiceConnectionStatus.Destroyed;
}

export function cleanupGuildVoice(guildId, { reason = 'cleanup', leaveChannel = true } = {}) {
  clearLeaveTimer(guildId);

  const queue = queues.get(guildId);
  if (queue) {
    queue.tracks = [];
    queue.current = null;
    try {
      queue.player?.stopTrack?.();
    } catch {}
    try {
      queue.player?.destroy?.();
    } catch {}
    if (leaveChannel && shoukaku) {
      shoukaku.leaveVoiceChannel?.(guildId)?.catch?.(() => {});
    }
    queues.delete(guildId);
  }

  const localQ = localQueues.get(guildId);
  if (localQ) {
    localQ.tracks = [];
    localQ.current = null;
    localQ.playing = false;
    localQ.skipping = false;
    localQ.starting = false;
    cleanupLocalProc(localQ);

    try {
      localQ.player?.stop?.(true);
    } catch {}

    const conn = localQ.connection || getVoiceConnection(guildId);
    if (conn) {
      try {
        conn.removeAllListeners?.();
        if (conn.state?.status !== VoiceConnectionStatus.Destroyed) {
          conn.destroy();
        }
      } catch (err) {
        console.warn(`⚠️ cleanupGuildVoice destroy (${guildId}):`, err?.message || err);
      }
    }
    localQ.connection = null;
    localQueues.delete(guildId);
  } else if (leaveChannel) {
    const strayConn = getVoiceConnection(guildId);
    if (strayConn && strayConn.state?.status !== VoiceConnectionStatus.Destroyed) {
      try {
        strayConn.removeAllListeners?.();
        strayConn.destroy();
      } catch {}
    }
  }

  console.log(`🧹 cleanupGuildVoice [${guildId}] (${reason})`);
}

export function registerMusicVoiceEvents(client) {
  if (voiceEventsRegistered) return;
  voiceEventsRegistered = true;

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guild = newState.guild || oldState.guild;
    if (!guild) return;

    const guildId = guild.id;
    const botId = client.user?.id;

    // บอทถูกเตะหรือออกห้องเอง -> ล้างสถานะทันที
    if (oldState.member?.id === botId && !newState.channelId) {
      cleanupGuildVoice(guildId, { reason: 'bot-left', leaveChannel: false });
      return;
    }

    // บอทย้ายห้อง -> อัปเดต channelId ของ localQ และยกเลิก timer เก่า
    if (oldState.member?.id === botId && newState.channelId && oldState.channelId !== newState.channelId) {
      clearLeaveTimer(guildId);
      const localQ = localQueues.get(guildId);
      if (localQ) localQ.channelId = newState.channelId;
      return;
    }

    const botChannelId =
      guild.members.me?.voice?.channelId ||
      localQueues.get(guildId)?.channelId ||
      null;

    if (!botChannelId) return;

    const voiceChannel = guild.channels.cache.get(botChannelId);
    if (!voiceChannel) return;

    const humanCount = voiceChannel.members.filter((m) => !m.user.bot).size;

    if (humanCount > 0) {
      clearLeaveTimer(guildId);
      return;
    }

    if (leaveTimers.has(guildId)) return;

    const timer = setTimeout(() => {
      leaveTimers.delete(guildId);
      const freshChannel = client.channels.cache.get(botChannelId);
      const stillEmpty =
        !freshChannel || freshChannel.members.filter((m) => !m.user.bot).size === 0;

      if (stillEmpty) {
        cleanupGuildVoice(guildId, { reason: 'channel-empty', leaveChannel: true });
      }
    }, 5000);

    timer.unref?.();
    leaveTimers.set(guildId, timer);
  });
}

export function initMusic(client) {
  registerMusicVoiceEvents(client);

  shoukaku = new Shoukaku(new Connectors.DiscordJS(client), getNodes(), {
    moveOnDisconnect: false,
    resume: false,
    reconnectTries: 5,
    reconnectInterval: 5000,
    restTimeout: 10000,
  });

  shoukaku.on('ready', (name) => {
    console.log(`🎵 Lavalink พร้อมใช้งาน: ${name}`);
  });

  shoukaku.on('error', (name, error) => {
    console.error(`❌ Lavalink Error [${name}]:`, error);
  });

  shoukaku.on('close', (name, code, reason) => {
    console.warn(`⚠️ Lavalink ปิดการเชื่อมต่อ [${name}] code=${code} reason=${reason}`);
  });
}

function getIdealNode() {
  if (!shoukaku) return null;
  const nodes = [...shoukaku.nodes.values()].filter((n) => n.state === 1);
  return nodes[0] || null;
}

function normalizeQuery(query) {
  const trimmed = query.trim();
  const spotifyTrackMatch = trimmed.match(/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/([a-zA-Z0-9]+)/);
  if (spotifyTrackMatch) {
    return `ytsearch:spotify track ${spotifyTrackMatch[1]}`;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `ytsearch:${trimmed}`;
}

function cleanupLocalProc(q) {
  const procs = [q.currentProc, q.ffmpegProc].filter(Boolean);
  for (const proc of procs) {
    try {
      if (!proc.killed) {
        proc.kill();
      }
    } catch (err) {
      console.warn('⚠️ cleanupLocalProc:', err?.message || err);
    }
  }
  q.currentProc = null;
  q.ffmpegProc = null;
}

function spawnYtDlpStream(query) {
  const target = /^https?:\/\//i.test(query) ? query : `ytsearch1:${query}`;

  const ytProc = spawn(
    'yt-dlp',
    ['-f', 'bestaudio/best', '-o', '-', '--no-playlist', '--quiet', target],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );

  const ffmpegProc = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      'pipe:1',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
  );

  ytProc.on('error', (err) => {
    console.error('❌ spawn yt-dlp error:', err.message);
    try {
      ffmpegProc.kill();
    } catch {}
  });

  ffmpegProc.on('error', (err) => {
    console.error('❌ spawn ffmpeg error:', err.message);
  });

  ytProc.stderr.on('data', (chunk) => {
    const msg = chunk.toString().trim();
    if (msg) console.error('⚠️ yt-dlp:', msg);
  });

  ffmpegProc.stderr.on('data', (chunk) => {
    const msg = chunk.toString().trim();
    if (msg) console.error('⚠️ ffmpeg:', msg);
  });

  ytProc.stdout.on('error', () => {});
  ffmpegProc.stdin.on('error', () => {});
  ytProc.stdout.pipe(ffmpegProc.stdin);

  const resource = createAudioResource(ffmpegProc.stdout, {
    inputType: StreamType.Raw,
    inlineVolume: true,
  });

  return { resource, proc: ytProc, ffmpegProc };
}

function getOrCreateLocalQueue(guildId, textChannel, channelId) {
  if (!localQueues.has(guildId)) {
    const player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });

    const q = {
      guildId,
      channelId,
      connection: null,
      player,
      textChannel,
      tracks: [],
      current: null,
      playing: false,
      skipping: false,
      starting: false,
      currentProc: null,
      ffmpegProc: null,
    };

    const advanceQueue = () => {
      cleanupLocalProc(q);
      if (q.skipping) {
        q.skipping = false;
      } else {
        q.tracks.shift();
      }
      q.current = null;
      q.playing = false;
      void playNextLocal(guildId);
    };

    player.on(AudioPlayerStatus.Idle, () => {
      if (q.starting) return;
      advanceQueue();
    });

    player.on('error', (err) => {
      console.error(`❌ Local AudioPlayer error (${guildId}):`, err);
      if (q.starting) return;
      advanceQueue();
    });

    localQueues.set(guildId, q);
  } else {
    const q = localQueues.get(guildId);
    if (textChannel) q.textChannel = textChannel;
    if (channelId) q.channelId = channelId;
  }

  return localQueues.get(guildId);
}

async function playNextLocal(guildId) {
  const q = localQueues.get(guildId);
  if (!q || q.starting) return;

  const next = q.tracks[0];
  if (!next) {
    q.current = null;
    q.playing = false;
    q.skipping = false;
    cleanupLocalProc(q);
    return;
  }

  q.starting = true;
  cleanupLocalProc(q);

  try {
    const { resource, proc, ffmpegProc } = spawnYtDlpStream(next.query);
    q.current = next;
    q.currentProc = proc;
    q.ffmpegProc = ffmpegProc;
    q.playing = true;

    q.player.play(resource);
    q.textChannel
      ?.send(`🎶 กำลังเล่น (yt-dlp + ffmpeg): **${next.title}**`)
      .catch(() => {});
  } catch (err) {
    console.error('❌ playNextLocal error:', err);
    cleanupLocalProc(q);
    q.tracks.shift();
    q.current = null;
    q.playing = false;
    q.starting = false;
    await playNextLocal(guildId);
    return;
  }

  q.starting = false;
}

async function playNextLavalink(guildId) {
  const queue = queues.get(guildId);
  if (!queue) return;

  const nextTrack = queue.tracks.shift();
  if (!nextTrack) {
    queue.current = null;
    return;
  }

  queue.current = nextTrack;

  try {
    await queue.player.playTrack({ track: { encoded: nextTrack.encoded } });
    await queue.player.setGlobalVolume(queue.volume);
    await queue.player.setPaused(false);
    queue.textChannel
      .send(`🎶 กำลังเล่น: **${nextTrack.info.title}** (${nextTrack.info.author})`)
      .catch(() => {});
  } catch (err) {
    console.error('❌ playTrack error:', err);
    queue.textChannel.send('⚠️ เล่นเพลงนี้ไม่สำเร็จ ข้ามไปเพลงถัดไปน้า').catch(() => {});
    await playNextLavalink(guildId);
  }
}

export async function handleMusicCommand(arg1, arg2, arg3) {
  const isObj = typeof arg1 === 'object' && arg1 !== null && 'message' in arg1;
  const message = isObj ? arg1.message : arg1;
  const cmd = (isObj ? arg1.cmd : arg2 || '').toLowerCase();
  const argText = (isObj ? arg1.argText : arg3 || '').trim();

  if (!MUSIC_COMMANDS.has(cmd)) return false;

  const guild = message.guild;
  if (!guild) return true;

  if (process.env.ENABLE_MUSIC === 'false') {
    await message.reply('🔇 โหมดเพลงปิดชั่วคราวบนโฮสต์นี้ครับ');
    return true;
  }

  if (cmd === 'voicecheck' || cmd === 'เช็กเสียง') {
    const voiceChannel = message.member?.voice?.channel;
    const me = guild.members.me;
    const perms = voiceChannel ? voiceChannel.permissionsFor(me) : null;
    const node = getIdealNode();
    const queue = queues.get(guild.id);
    const localQ = localQueues.get(guild.id);

    const report = [
      `• Lavalink Node: **${node ? 'CONNECTED' : 'DISCONNECTED (ใช้ yt-dlp + ffmpeg fallback ได้)'}**`,
      `• ห้องเสียงของคุณ: **${voiceChannel ? voiceChannel.name : 'ไม่ได้อยู่ในห้องเสียง'}**`,
      `• สิทธิ์ Connect / Speak: **${perms?.has(PermissionsBitField.Flags.Connect)} / ${perms?.has(PermissionsBitField.Flags.Speak)}**`,
      `• สถานะบอทในห้อง: **serverMute=${me?.voice?.serverMute ?? false}, suppress=${me?.voice?.suppress ?? false}**`,
      `• กำลังเล่น: **${queue?.current?.info?.title || localQ?.current?.title || 'ไม่มี'}**`,
    ].join('\n');

    await message.reply(`🔍 **ผลตรวจระบบเสียง**\n${report}`);
    return true;
  }

  if (cmd === 'play' || cmd === 'p') {
    const voiceChannel = message.member?.voice?.channel;
    if (!voiceChannel) {
      await message.reply('แง~ เข้าห้องเสียง (Voice Channel) ก่อนเรียก `!>play` น้า');
      return true;
    }

    const perms = voiceChannel.permissionsFor(guild.members.me);
    if (!perms?.has(PermissionsBitField.Flags.Connect) || !perms?.has(PermissionsBitField.Flags.Speak)) {
      await message.reply('⚠️ บอทไม่มีสิทธิ์ **Connect** หรือ **Speak** ในห้องเสียงนี้ครับ');
      return true;
    }

    if (!argText) {
      await message.reply('พิมพ์ชื่อเพลงหรือลิงก์ด้วยน้า เช่น `!>play ชื่อเพลง`');
      return true;
    }

    clearLeaveTimer(guild.id);

    const node = getIdealNode();

    if (node) {
      const identifier = normalizeQuery(argText);
      const res = await node.rest.resolve(identifier);

      let tracks = [];
      if (res?.loadType === 'track') tracks = [res.data];
      else if (res?.loadType === 'playlist') tracks = res.data?.tracks || [];
      else if (res?.loadType === 'search') tracks = res.data || [];

      if (!tracks.length) {
        await message.reply('ไม่เจอเพลงที่ค้นหาเลยค้าบ ลองเปลี่ยนคำค้นหาดูน้า');
        return true;
      }

      let queue = queues.get(guild.id);
      const botNotInVoice = !guild.members.me?.voice?.channelId;
      if (queue && botNotInVoice) {
        cleanupGuildVoice(guild.id, { reason: 'stale-lavalink-queue', leaveChannel: false });
        queue = null;
      }

      if (!queue) {
        const player = await shoukaku.joinVoiceChannel({
          guildId: guild.id,
          channelId: voiceChannel.id,
          shardId: guild.shardId ?? 0,
          deaf: true,
        });

        queue = {
          player,
          channelId: voiceChannel.id,
          textChannel: message.channel,
          tracks: [],
          current: null,
          volume: 80,
        };
        queues.set(guild.id, queue);

        player.on('end', async () => {
          await playNextLavalink(guild.id);
        });

        player.on('stuck', () => {
          console.warn('⚠️ Player stuck in guild', guild.id);
          message.channel.send('⚠️ สตรีมเสียงค้าง กำลังข้ามเพลงถัดไป...').catch(() => {});
          playNextLavalink(guild.id);
        });

        player.on('closed', () => {
          cleanupGuildVoice(guild.id, { reason: 'lavalink-closed', leaveChannel: false });
        });
      }

      const track = tracks[0];
      queue.tracks.push(track);

      if (!queue.current) {
        await playNextLavalink(guild.id);
      } else {
        await message.reply(`➕ เพิ่มลงคิวแล้ว: **${track.info.title}**`);
      }
      return true;
    }

    const localQ = getOrCreateLocalQueue(guild.id, message.channel, voiceChannel.id);
    localQ.textChannel = message.channel;
    localQ.channelId = voiceChannel.id;

    // ซ่อม connection ที่ตายหรือย้ายห้องอัตโนมัติก่อนเล่น
    const existingConn = localQ.connection || getVoiceConnection(guild.id);
    const channelMismatch =
      existingConn && existingConn.joinConfig?.channelId !== voiceChannel.id;

    if (!isConnectionUsable(existingConn) || channelMismatch) {
      if (existingConn) {
        try {
          existingConn.removeAllListeners?.();
          if (existingConn.state?.status !== VoiceConnectionStatus.Destroyed) {
            existingConn.destroy();
          }
        } catch {}
      }

      const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true,
      });

      connection.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
          ]);
        } catch {
          cleanupGuildVoice(guild.id, { reason: 'voice-disconnected', leaveChannel: false });
        }
      });

      connection.on(VoiceConnectionStatus.Destroyed, () => {
        if (localQueues.get(guild.id)?.connection === connection) {
          localQueues.get(guild.id).connection = null;
        }
      });

      connection.on('error', (err) => {
        console.error('❌ VoiceConnection error:', err);
      });

      connection.subscribe(localQ.player);
      localQ.connection = connection;
    }

    localQ.tracks.push({ query: argText, title: argText });
    await message.reply(`➕ เพิ่มลงคิว (โหมดสำรอง) แล้ว: **${argText}**`);

    if (!localQ.playing) {
      await playNextLocal(guild.id);
    }
    return true;
  }

  const queue = queues.get(guild.id);
  const localQ = localQueues.get(guild.id);

  if (!queue && !localQ) {
    await message.reply('ตอนนี้ยังไม่มีคิวเพลงในห้องนี้ค้าบ');
    return true;
  }

  if (cmd === 'skip' || cmd === 's') {
    if (queue) {
      await queue.player.stopTrack();
    } else if (localQ) {
      localQ.skipping = true;
      localQ.tracks.shift();
      cleanupLocalProc(localQ);
      localQ.player.stop();
    }
    await message.reply('⏭️ ข้ามเพลงให้แล้วค้าบ');
    return true;
  }

  if (cmd === 'stop' || cmd === 'leave') {
    cleanupGuildVoice(guild.id, { reason: 'stop-command', leaveChannel: true });
    await message.reply('⏹️ หยุดเล่นและออกจากห้องเสียงแล้วน้า');
    return true;
  }

  if (cmd === 'queue' || cmd === 'q') {
    const activeTracks = queue ? queue.tracks : localQ.tracks;
    const currentTitle = queue?.current?.info?.title || localQ?.current?.title || '-';
    const list = activeTracks
      .slice(0, 10)
      .map((t, i) => `${i + 1}. ${t.info?.title || t.title}`)
      .join('\n');
    await message.reply(
      `📜 **กำลังเล่น:** ${currentTitle}\n${list || 'ไม่มีคิวถัดไป'}`
    );
    return true;
  }

  return true;
}