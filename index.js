import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  Partials,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  BOT_NAME,
  CMS_CARD_TEXT,
  DISCORD_TOKEN,
  FOLLOW_TEXT,
  LIVE_TEXT,
  OWNER_ID,
  PREFIX,
} from './config.js';
import {
  clearChannelMemory,
  detectMoodEmoji,
  generateChatReply,
} from './chat.js';
import { initMusic, handleMusicCommand, registerMusicVoiceEvents } from './music.js';

const NICKNAME_FILE = path.join(process.cwd(), 'nicknames.json');
const customNicknames = new Map();

function loadCustomNicknames() {
  if (!fs.existsSync(NICKNAME_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(NICKNAME_FILE, 'utf8'));
    for (const [userId, nick] of Object.entries(raw)) {
      if (typeof nick === 'string' && nick.trim()) {
        customNicknames.set(userId, nick.trim());
      }
    }
  } catch (err) {
    console.error('❌ โหลด nicknames.json ไม่สำเร็จ:', err);
  }
}

function saveCustomNicknames() {
  const obj = Object.fromEntries(customNicknames.entries());
  fs.writeFileSync(NICKNAME_FILE, JSON.stringify(obj, null, 2), 'utf8');
}

function resolveNickname(message) {
  return (
    customNicknames.get(message.author.id) ||
    message.member?.displayName ||
    message.author.globalName ||
    message.author.username
  );
}

const CHAT_SESSIONS_FILE = path.join(process.cwd(), 'chat_sessions.json');
const activeChatChannels = new Set();

function loadChatSessions() {
  if (!fs.existsSync(CHAT_SESSIONS_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(CHAT_SESSIONS_FILE, 'utf8'));
    if (Array.isArray(raw)) {
      for (const chId of raw) {
        if (typeof chId === 'string') activeChatChannels.add(chId);
      }
    }
  } catch (err) {
    console.error('❌ โหลด chat_sessions.json ไม่สำเร็จ:', err);
  }
}

function saveChatSessions() {
  fs.writeFileSync(
    CHAT_SESSIONS_FILE,
    JSON.stringify([...activeChatChannels], null, 2),
    'utf8'
  );
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.Channel],
});

async function replyWithMood(message, promptText) {
  const moodEmoji = await detectMoodEmoji(promptText);
  await message.react(moodEmoji).catch(() => {});

  const nickname = resolveNickname(message);

  await message.channel.sendTyping();
  const replyText = await generateChatReply({
    channelId: message.channel.id,
    username: nickname,
    userText: promptText,
  });

  await message.reply(replyText);
}

client.once(Events.ClientReady, (readyClient) => {
  registerMusicVoiceEvents(readyClient);
  if (process.env.ENABLE_MUSIC !== 'false') {
    initMusic(readyClient);
  } else {
    console.log('🔇 ENABLE_MUSIC=false — ข้ามการเริ่มระบบเพลง');
  }
  console.log(`🤖 ออนไลน์แล้วในชื่อ ${readyClient.user.tag} (${BOT_NAME} | Prefix: ${PREFIX})`);
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;

  const content = message.content.trim();
  const botMentioned = message.mentions.has(client.user);
  const replyingToBot = message.reference?.messageId
    ? (await message.channel.messages.fetch(message.reference.messageId).catch(() => null))?.author?.id === client.user.id
    : false;

  if (content.startsWith(PREFIX)) {
    const raw = content.slice(PREFIX.length).trim();
    if (!raw) return;

    const spaceIdx = raw.indexOf(' ');
    const cmd = (spaceIdx === -1 ? raw : raw.slice(0, spaceIdx)).toLowerCase();
    const argText = spaceIdx === -1 ? '' : raw.slice(spaceIdx + 1).trim();

    if (message.guild && (await handleMusicCommand({ message, cmd, argText, client }))) {
      return;
    }

    if (cmd === 'live') {
      await message.reply(LIVE_TEXT);
      return;
    }

    if (cmd === 'ติดตาม' || cmd === 'follow' || cmd === 'socials') {
      await message.reply(FOLLOW_TEXT);
      return;
    }

    if (cmd === 'help' || cmd === 'คำสั่ง') {
      await message.reply(
        [
          `**คำสั่งของ ${BOT_NAME} (Prefix: \`${PREFIX}\`)**`,
          `• \`${PREFIX}live\` — ช่องทางและเวลาไลฟ์`,
          `• \`${PREFIX}ติดตาม\` — ช่องทางโซเชียล`,
          `• \`${PREFIX}cms\` — เปิดการ์ดและแบบฟอร์มสั่ง Commission`,
          `• \`${PREFIX}ชื่อเล่น <ชื่อ>\` — ตั้ง/ดู/ลบ ชื่อเล่นให้ ${BOT_NAME} เรียก`,
          `• \`${PREFIX}คุย <ข้อความ>\` — เปิดโหมดคุยต่อเนื่องในห้องนี้`,
          `• \`${PREFIX}จบคุย\` — พักโหมดคุยต่อเนื่องในห้องนี้`,
          `• \`${PREFIX}ลืม\` — ล้างความจำและปิดโหมดคุยต่อเนื่องในห้องนี้`,
        ].join('\n')
      );
      return;
    }

    if (cmd === 'ชื่อเล่น' || cmd === 'nick') {
      const userId = message.author.id;

      if (!argText) {
        const current = customNicknames.get(userId);
        await message.reply(
          current
            ? `ตอนนี้${BOT_NAME}เรียกคุณว่า **${current}** ค้าบ (พิมพ์ \`${PREFIX}ชื่อเล่น ลบ\` เพื่อล้างได้นะ)`
            : `ยังไม่ได้ตั้งชื่อเล่นแยกไว้ค้าบ ตอนนี้${BOT_NAME}เรียกตามชื่อในดิสไปก่อน ลองพิมพ์ \`${PREFIX}ชื่อเล่น <ชื่อ>\` ดูนะ`
        );
        return;
      }

      if (['ลบ', 'reset', 'clear'].includes(argText.toLowerCase())) {
        customNicknames.delete(userId);
        saveCustomNicknames();
        await message.reply(`🗑️ ลบชื่อเล่นที่ตั้งไว้แล้วค้าบ เดี๋ยว${BOT_NAME}กลับไปเรียกตามชื่อในดิสแทนนะ`);
        return;
      }

      const cleanNick = argText.slice(0, 32);
      customNicknames.set(userId, cleanNick);
      saveCustomNicknames();
      await message.reply(`💖 จำชื่อเล่น **${cleanNick}** ไว้แล้วค้าบ ต่อจากนี้${BOT_NAME}จะเรียกแบบนี้เลย!`);
      return;
    }

    if (cmd === 'cms' || cmd === 'สั่งงาน' || cmd === 'commission') {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('open_cms_modal')
          .setLabel('สนใจสั่ง ᴄᴏᴍᴍɪꜱꜱɪᴏɴ (DM)')
          .setStyle(ButtonStyle.Primary)
      );

      const imagePath = path.join(process.cwd(), 'Miki.png');
      const payload = { content: CMS_CARD_TEXT, components: [row] };

      if (fs.existsSync(imagePath)) {
        payload.files = [new AttachmentBuilder(imagePath, { name: 'Miki.png' })];
      }

      await message.reply(payload);
      return;
    }

    if (cmd === 'ลืม' || cmd === 'resetmemory') {
      clearChannelMemory(message.channel.id);
      activeChatChannels.delete(message.channel.id);
      saveChatSessions();
      await message.reply(
        `ล้างความจำและปิดโหมดคุยต่อเนื่องในห้องนี้ให้แล้วค้าบ ${resolveNickname(message)} พิมพ์ \`${PREFIX}คุย\` เพื่อเริ่มใหม่ได้เลย!`
      );
      return;
    }

    if (cmd === 'จบคุย' || cmd === 'stopchat') {
      activeChatChannels.delete(message.channel.id);
      saveChatSessions();
      await message.reply(
        `โอเคค้าบ ${resolveNickname(message)} ${BOT_NAME}พักโหมดตอบทุกข้อความในห้องนี้ก่อนนะ (พิมพ์ \`${PREFIX}คุย\` ได้ตลอด)`
      );
      return;
    }

    if (cmd === 'คุย' || cmd === 'chat') {
      activeChatChannels.add(message.channel.id);
      saveChatSessions();

      if (!argText) {
        await message.reply(
          `เปิดโหมดคุยกับ ${BOT_NAME} ในห้องนี้แล้วค้าบ ${resolveNickname(message)} พิมพ์คุยปกติได้เลย (พิมพ์ \`${PREFIX}จบคุย\` เพื่อพัก)`
        );
        return;
      }
      await replyWithMood(message, argText);
      return;
    }

    return;
  }

  if (botMentioned || replyingToBot) {
    const cleaned = content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim();
    if (!cleaned) return;
    await replyWithMood(message, cleaned);
    return;
  }

  if (activeChatChannels.has(message.channel.id)) {
    if (!content) return;
    await replyWithMood(message, content);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton() && interaction.customId === 'open_cms_modal') {
    const modal = new ModalBuilder()
      .setCustomId('cms_order_modal')
      .setTitle(`สั่ง Commission — ${BOT_NAME}`);

    const typeInput = new TextInputBuilder()
      .setCustomId('cms_type')
      .setLabel('ประเภทงานที่ต้องการ')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('เช่น Chibi / Body / Tuber / YCH')
      .setRequired(true);

    const qtyInput = new TextInputBuilder()
      .setCustomId('cms_qty')
      .setLabel('กี่ชิ้นงาน')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('เช่น 1 / 2 / 3')
      .setRequired(true);

    const deadlineInput = new TextInputBuilder()
      .setCustomId('cms_deadline')
      .setLabel('เดดไลน์')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('เช่น ภายในสิ้นเดือน / ไม่เร่ง')
      .setRequired(false);

    modal.addComponents(
      new ActionRowBuilder().addComponents(typeInput),
      new ActionRowBuilder().addComponents(qtyInput),
      new ActionRowBuilder().addComponents(deadlineInput)
    );

    await interaction.showModal(modal);
    return;
  }

  if (interaction.isModalSubmit() && interaction.customId === 'cms_order_modal') {
    const typeVal = interaction.fields.getTextInputValue('cms_type');
    const qtyVal = interaction.fields.getTextInputValue('cms_qty');
    const deadlineVal = interaction.fields.getTextInputValue('cms_deadline') || 'ไม่ได้ระบุ';

    const nick =
      customNicknames.get(interaction.user.id) ||
      interaction.member?.displayName ||
      interaction.user.globalName ||
      interaction.user.username;

    const orderEmbed = new EmbedBuilder()
      .setTitle('📩 มีคำสั่งซื้อ Commission ใหม่')
      .setColor(0xff8fab)
      .addFields(
        { name: 'ลูกค้า', value: `${nick} (<@${interaction.user.id}> / ID: \`${interaction.user.id}\`)` },
        { name: 'ประเภทงานที่ต้องการ', value: typeVal },
        { name: 'กี่ชิ้นงาน', value: qtyVal },
        { name: 'เดดไลน์', value: deadlineVal }
      )
      .setTimestamp();

    try {
      if (OWNER_ID) {
        const owner = await client.users.fetch(OWNER_ID);
        await owner.send({ embeds: [orderEmbed] });
      }
      await interaction.reply({
        content: `ส่งคำสั่งซื้อให้เจ้าของเรียบร้อยแล้วค้าบ **${nick}** เดี๋ยวเจ้าของทัก DM ไปคุยต่อนะ!`,
        ephemeral: true,
      });
    } catch (err) {
      console.error('❌ ส่ง DM หาเจ้าของไม่สำเร็จ:', err);
      await interaction.reply({
        content: 'รับข้อมูลแล้วแต่ส่ง DM หาเจ้าของไม่สำเร็จ ลองแจ้งเจ้าของในเซิร์ฟเวอร์เพิ่มนะค้าบ',
        ephemeral: true,
      });
    }
  }
});

loadCustomNicknames();
loadChatSessions();
client.login(DISCORD_TOKEN);