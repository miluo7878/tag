// 方块外观定义（客户端 / 房间引擎共用）
export const SKIN_COLORS = ['#ff6b6b', '#ffa94d', '#ffd43b', '#51cf66', '#38d9a9', '#4dabf7', '#9775fa', '#f783ac'];
export const SKIN_ICONS = ['★', '●', '▲', '✚', '◆', '■', '✦', '☰'];
export const SKIN_PATTERNS = [['solid', '纯色'], ['stripe', '斜纹'], ['checker', '棋盘'], ['frame', '内框']];

export function sanitizeSkin(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    color: SKIN_COLORS.includes(s.color) ? s.color : SKIN_COLORS[5],
    icon: SKIN_ICONS.includes(s.icon) ? s.icon : SKIN_ICONS[0],
    pattern: SKIN_PATTERNS.some(([p]) => p === s.pattern) ? s.pattern : 'solid',
  };
}
