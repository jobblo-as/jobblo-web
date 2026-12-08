/**
 * A chat an admin restricted («Chat begrenset» on a chat report): `restrictedAt`, or a chat
 * restricted before that field existed (`status: 'restricted'`). Nobody writes in it or makes a
 * deal there until an admin lifts it.
 */
const isChatRestricted = (chat) => Boolean(chat?.restrictedAt) || chat?.status === 'restricted';

module.exports = { isChatRestricted };
