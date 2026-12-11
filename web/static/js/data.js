// Static game data: difficulties, weapons, monsters, items, level themes and names.
'use strict';

export const DIFFICULTIES = [
  { id: 'super-easy', name: 'Super Easy', desc: 'A gentle stroll. Monsters are feeble and supplies plentiful.', hp: 0.5, dmg: 0.35, count: 0.55, speed: 0.8, ammo: 2.0, health: 2.0, react: 1.8, score: 0.5, lives: 5 },
  { id: 'easy', name: 'Easy', desc: 'For those who want the story without the pain.', hp: 0.75, dmg: 0.6, count: 0.75, speed: 0.9, ammo: 1.5, health: 1.5, react: 1.35, score: 0.75, lives: 4 },
  { id: 'normal', name: 'Normal', desc: 'The way Wolf van Doomstein is meant to be fought.', hp: 1, dmg: 1, count: 1, speed: 1, ammo: 1, health: 1, react: 1, score: 1, lives: 3 },
  { id: 'hard', name: 'Hard', desc: 'More monsters, harder hits, fewer medkits.', hp: 1.25, dmg: 1.3, count: 1.25, speed: 1.08, ammo: 0.85, health: 0.85, react: 0.85, score: 1.5, lives: 3 },
  { id: 'super-hard', name: 'Super Hard', desc: 'The dungeons are crowded and every shot counts.', hp: 1.5, dmg: 1.7, count: 1.5, speed: 1.15, ammo: 0.75, health: 0.7, react: 0.7, score: 2, lives: 2 },
  { id: 'insane', name: 'Insane', desc: 'Pure madness. One life. No mercy.', hp: 2, dmg: 2.2, count: 1.8, speed: 1.25, ammo: 0.6, health: 0.55, react: 0.55, score: 3, lives: 1 },
];
export const difficulty = (id) => DIFFICULTIES.find((d) => d.id === id) || DIFFICULTIES[2];

// Weapons. dmg = [min,max] per bullet/pellet; cd = seconds between shots.
export const WEAPONS = [
  { id: 'knife', slot: 1, name: 'Trench Knife', ammo: null, use: 0, dmg: [22, 34], cd: 0.42, melee: 1.25, sfx: 'knife', shake: 0.05 },
  { id: 'pistol', slot: 2, name: 'Service Pistol', ammo: 'bullets', use: 1, dmg: [12, 18], cd: 0.34, spread: 0.012, sfx: 'pistol', shake: 0.12, light: [1, 0.75, 0.4] },
  { id: 'shotgun', slot: 3, name: 'Coach Gun', ammo: 'shells', use: 1, pellets: 7, dmg: [8, 13], cd: 0.92, spread: 0.085, sfx: 'shotgun', shake: 0.45, light: [1, 0.7, 0.35], after: 'shotgun_pump' },
  { id: 'chaingun', slot: 4, name: 'Rotary Chaingun', ammo: 'bullets', use: 1, dmg: [10, 14], cd: 0.085, spread: 0.035, sfx: 'chaingun', shake: 0.15, light: [1, 0.8, 0.45] },
  { id: 'rocket', slot: 5, name: 'Rocket Launcher', ammo: 'rockets', use: 1, cd: 0.8, proj: 'rocket', dmg: [70, 90], splash: 130, radius: 2.6, speed: 15, sfx: 'rocket_fire', shake: 0.35, light: [1, 0.6, 0.3] },
  { id: 'plasma', slot: 6, name: 'Plasma Rifle', ammo: 'cells', use: 1, cd: 0.1, proj: 'plasma', dmg: [22, 30], speed: 24, sfx: 'plasma', shake: 0.08, light: [0.4, 0.7, 1] },
  { id: 'lightning', slot: 7, name: 'Tesla Coilgun', ammo: 'cells', use: 1, cd: 0.075, beam: 9, dmg: [8, 12], sfx: 'lightning', shake: 0.06, light: [0.6, 0.8, 1] },
  { id: 'cannon', slot: 8, name: 'Doom Cannon', ammo: 'cells', use: 40, cd: 1.6, charge: 0.8, proj: 'cannon_ball', dmg: [500, 600], splash: 450, radius: 5.5, speed: 13, sfx: 'cannon_fire', shake: 1.0, light: [0.4, 1, 0.4] },
];
export const weaponById = (id) => WEAPONS.find((w) => w.id === id);
export const AMMO_MAX = { bullets: 200, shells: 50, rockets: 50, cells: 300 };
export const WEAPON_LEVEL = { shotgun: 2, chaingun: 5, rocket: 8, plasma: 14, lightning: 21, cannon: 29 };

// Monsters. Attack kinds: hitscan, proj, melee, burst, beam. Speed in tiles/s, sight in tiles.
export const MONSTERS = {
  grunt: { name: 'Undead Trooper', hp: 30, speed: 1.6, radius: 0.28, attack: 'hitscan', dmg: [5, 11], range: 14, cd: 1.5, score: 100, xp: 10, voice: 'grunt', drop: 'ammo_bullets', from: 1 },
  imp: { name: 'Ember Imp', hp: 45, speed: 1.9, radius: 0.3, attack: 'proj', proj: 'fireball', pspeed: 7, dmg: [10, 16], range: 16, cd: 1.7, melee: [6, 12], score: 150, xp: 15, voice: 'imp', from: 1 },
  hound: { name: 'Hellhound', hp: 40, speed: 3.6, radius: 0.32, attack: 'melee', dmg: [8, 14], range: 1.0, cd: 0.8, score: 120, xp: 12, voice: 'hound', from: 3 },
  skeleton: { name: 'Bone Warrior', hp: 75, speed: 2.0, radius: 0.3, attack: 'melee', dmg: [12, 18], range: 1.1, cd: 1.0, score: 200, xp: 20, voice: 'skeleton', from: 5 },
  spider: { name: 'Crypt Spider', hp: 60, speed: 2.7, radius: 0.36, attack: 'proj', proj: 'acid', pspeed: 8, dmg: [8, 14], range: 12, cd: 1.4, score: 180, xp: 18, voice: 'spider', from: 7 },
  cultist: { name: 'Hooded Cultist', hp: 60, speed: 1.5, radius: 0.28, attack: 'proj', proj: 'shadow_orb', pspeed: 5.5, homing: 1.6, dmg: [14, 20], range: 18, cd: 2.0, score: 220, xp: 22, voice: 'cultist', drop: 'ammo_cells', from: 9 },
  wraith: { name: 'Wailing Wraith', hp: 85, speed: 2.3, radius: 0.3, attack: 'melee', dmg: [10, 16], range: 1.1, cd: 0.9, fly: 0.25, ghost: true, score: 250, xp: 25, voice: 'wraith', from: 11 },
  knight: { name: 'Death Knight', hp: 230, speed: 1.7, radius: 0.36, attack: 'melee', dmg: [24, 34], range: 1.25, cd: 1.2, block: 0.5, score: 450, xp: 45, voice: 'knight', from: 13 },
  eye: { name: 'Watcher Eye', hp: 120, speed: 1.5, radius: 0.34, attack: 'beam', dmg: [12, 16], range: 12, cd: 1.8, fly: 0.35, score: 300, xp: 30, voice: 'eye', drop: 'ammo_cells', from: 15 },
  mutant: { name: 'Toxic Mutant', hp: 170, speed: 1.4, radius: 0.38, attack: 'proj', proj: 'acid', spread: 3, pspeed: 8, dmg: [8, 12], range: 10, cd: 1.6, score: 350, xp: 35, voice: 'mutant', from: 21 },
  trooper: { name: 'Cyber Trooper', hp: 130, speed: 1.8, radius: 0.32, attack: 'burst', dmg: [6, 10], range: 16, cd: 1.7, burst: 4, score: 380, xp: 38, voice: 'grunt', drop: 'ammo_bullets', from: 23 },
  gargoyle: { name: 'Gargoyle', hp: 160, speed: 3.0, radius: 0.36, attack: 'proj', proj: 'fireball', pspeed: 9, dmg: [12, 18], range: 14, cd: 1.6, melee: [16, 24], fly: 0.4, score: 400, xp: 40, voice: 'gargoyle', from: 26 },
  brute: { name: 'Cleaver Brute', hp: 420, speed: 1.8, radius: 0.45, attack: 'melee', dmg: [36, 50], range: 1.4, cd: 1.3, score: 700, xp: 70, voice: 'brute', from: 31 },
  reaper: { name: 'Soul Reaper', hp: 320, speed: 2.4, radius: 0.34, attack: 'proj', proj: 'shadow_orb', pspeed: 7, homing: 2.2, dmg: [18, 26], range: 16, cd: 1.6, melee: [30, 42], teleport: true, score: 800, xp: 80, voice: 'reaper', from: 34 },
  boss_minion: { name: 'Burning Skull', hp: 35, speed: 3.2, radius: 0.22, attack: 'melee', dmg: [6, 10], range: 0.9, cd: 0.7, fly: 0.45, score: 50, xp: 5, voice: 'imp', minion: true, from: 99 },
  boss_golem: { name: 'The Iron Warden', hp: 4000, speed: 1.5, radius: 0.9, attack: 'boss', dmg: [30, 45], range: 22, cd: 1.0, score: 10000, xp: 1000, voice: 'boss_golem', boss: true, from: 99 },
  boss_queen: { name: 'The Brood Queen', hp: 6000, speed: 1.9, radius: 1.0, attack: 'boss', dmg: [30, 45], range: 22, cd: 0.9, score: 20000, xp: 2000, voice: 'boss_queen', boss: true, from: 99 },
  boss_lich: { name: 'The Archlich', hp: 6500, speed: 1.7, radius: 0.8, attack: 'boss', dmg: [30, 45], range: 24, cd: 0.8, fly: 0.3, score: 30000, xp: 3000, voice: 'boss_lich', boss: true, from: 99 },
  boss_doom: { name: 'Doomstein', hp: 14000, speed: 1.6, radius: 1.2, attack: 'boss', dmg: [40, 60], range: 26, cd: 0.7, score: 100000, xp: 10000, voice: 'boss_doom', boss: true, from: 99 },
};

export const ITEMS = {
  health_small: { heal: 10, sfx: 'pickup_health', msg: 'Health vial' },
  health_large: { heal: 25, sfx: 'pickup_health', msg: 'Medkit' },
  armor_light: { armor: 50, sfx: 'pickup_armor', msg: 'Light armor' },
  armor_heavy: { armor: 100, sfx: 'pickup_armor', msg: 'Heavy armor' },
  ammo_bullets: { ammo: ['bullets', 20], sfx: 'pickup_ammo', msg: 'Bullets' },
  ammo_shells: { ammo: ['shells', 8], sfx: 'pickup_ammo', msg: 'Shells' },
  ammo_rockets: { ammo: ['rockets', 5], sfx: 'pickup_ammo', msg: 'Rockets' },
  ammo_cells: { ammo: ['cells', 40], sfx: 'pickup_ammo', msg: 'Energy cells' },
  key_red: { key: 'red', sfx: 'pickup_key', msg: 'Red key' },
  key_blue: { key: 'blue', sfx: 'pickup_key', msg: 'Blue key' },
  key_gold: { key: 'gold', sfx: 'pickup_key', msg: 'Gold key' },
  treasure_coin: { score: 100, xp: 5, sfx: 'pickup_treasure', msg: 'Gold coins', treasure: true },
  treasure_chalice: { score: 500, xp: 15, sfx: 'pickup_treasure', msg: 'Jeweled chalice', treasure: true },
  treasure_gem: { score: 1000, xp: 25, sfx: 'pickup_treasure', msg: 'Blood gem', treasure: true },
  treasure_crown: { score: 5000, xp: 60, sfx: 'pickup_treasure', msg: 'Crown of Doomstein', treasure: true },
  xp_orb: { xp: 50, sfx: 'xp_gain', msg: 'Experience orb' },
  power_strength: { power: 'strength', time: 30, heal: 100, sfx: 'pickup_powerup', msg: 'BERSERK! Quad strength' },
  power_shield: { power: 'shield', time: 20, sfx: 'pickup_powerup', msg: 'Invulnerability!' },
  power_haste: { power: 'haste', time: 25, sfx: 'pickup_powerup', msg: 'Haste! Endless stamina' },
  megasphere: { heal: 200, armor: 200, over: true, sfx: 'pickup_powerup', msg: 'MEGASPHERE!' },
  map: { map: true, sfx: 'pickup_item', msg: 'Level map revealed' },
  lifeup: { life: 1, sfx: 'pickup_powerup', msg: 'Extra life!' },
};

// Decorations: block = solid, light = [r,g,b,radius,height], top = hangs from the ceiling.
export const DECOR = {
  torch: { block: true, light: [1.0, 0.55, 0.22, 5.5, 0.75], anim: 4, flicker: true },
  brazier: { block: true, light: [1.0, 0.5, 0.18, 6.5, 0.6], anim: 4, flicker: true },
  barrel: { block: true, explode: true, hp: 20 },
  barrel_burst: { block: false },
  pillar: { block: true },
  tech_pillar: { block: true, light: [0.35, 0.7, 1.0, 5, 0.6] },
  lamp: { block: true, light: [1.0, 0.85, 0.6, 6, 0.8] },
  chandelier: { block: false, top: true, light: [1.0, 0.8, 0.5, 8, 0.9] },
  plant: { block: true },
  bones: { block: false },
  table: { block: true, light: [1.0, 0.7, 0.4, 3.5, 0.5], flicker: true },
  statue: { block: true },
  cage: { block: false, top: true },
  crystal: { block: true, light: [0.6, 0.3, 1.0, 5, 0.5] },
  skull_pole: { block: true },
  armor_stand: { block: true },
  blood_pool: { block: false, flat: true },
  tree_dead: { block: true },
  banner_stand: { block: true },
  computer: { block: true, light: [0.3, 1.0, 0.6, 3.5, 0.5], anim: 4 },
  lava_pot: { block: true, light: [1.0, 0.4, 0.1, 5, 0.6], anim: 4, flicker: true },
};

// Level themes: which materials and decorations each uses, and the mood.
export const THEMES = {
  dungeon: {
    walls: ['stone', 'stone_moss', 'brick_dark', 'stone_blood', 'banner_red'], floor: ['floor_flagstone', 'floor_flagstone', 'floor_dirt', 'floor_flagstone', 'floor_blood'], ceil: ['ceil_stone', 'ceil_rock'],
    door: 'door_wood', liquid: 'water', decor: ['torch', 'torch', 'brazier', 'bones', 'cage', 'skull_pole', 'barrel', 'pillar', 'blood_pool'],
    fog: [0.05, 0.04, 0.035], fogDensity: 0.085, ambient: [0.085, 0.075, 0.07], sky: null,
  },
  manor: {
    walls: ['wood_panel', 'wallpaper', 'wallpaper_green', 'bookshelf', 'portrait', 'brick_red', 'window_stained'], floor: ['floor_wood', 'floor_carpet', 'floor_tile'], ceil: ['ceil_plaster', 'ceil_wood'],
    door: 'door_wood', liquid: 'water', decor: ['lamp', 'chandelier', 'plant', 'table', 'statue', 'armor_stand', 'banner_stand', 'chandelier', 'blood_pool'],
    outdoor: { floor: 'floor_dirt', decor: ['tree_dead', 'skull_pole', 'brazier'] },
    fog: [0.05, 0.05, 0.065], fogDensity: 0.075, ambient: [0.075, 0.075, 0.09], sky: 'night',
  },
  tech: {
    walls: ['metal_panel', 'tech_panel', 'tech_pipes', 'hazard', 'metal_panel'], floor: ['floor_metal', 'floor_grate', 'floor_tile'], ceil: ['ceil_tech'],
    door: 'door_metal', liquid: 'slime', decor: ['tech_pillar', 'computer', 'barrel', 'barrel', 'lamp', 'crystal'],
    fog: [0.03, 0.045, 0.06], fogDensity: 0.07, ambient: [0.07, 0.085, 0.1], sky: null,
  },
  hell: {
    walls: ['lava_rock', 'flesh', 'bone_wall', 'brick_dark', 'stone_blood'], floor: ['floor_hellrock', 'floor_hellrock', 'floor_dirt', 'floor_blood'], ceil: ['ceil_hell', 'ceil_rock'],
    door: 'door_metal', liquid: 'lava', decor: ['brazier', 'skull_pole', 'bones', 'lava_pot', 'tree_dead', 'crystal', 'blood_pool'],
    fog: [0.09, 0.025, 0.015], fogDensity: 0.08, ambient: [0.11, 0.05, 0.04], sky: 'hell',
  },
  cave: {
    walls: ['cave_rock', 'cave_rock', 'stone_moss', 'ice'], floor: ['floor_dirt', 'floor_ice', 'floor_flagstone'], ceil: ['ceil_rock'],
    door: 'door_wood', liquid: 'water', decor: ['crystal', 'crystal', 'bones', 'torch', 'tree_dead', 'brazier'],
    fog: [0.03, 0.045, 0.06], fogDensity: 0.09, ambient: [0.06, 0.07, 0.09], sky: null,
  },
  crypt: {
    walls: ['marble', 'stone', 'bone_wall', 'brick_dark'], floor: ['floor_tile', 'floor_flagstone'], ceil: ['ceil_stone'],
    door: 'door_metal', liquid: 'slime', decor: ['brazier', 'statue', 'bones', 'cage', 'crystal', 'torch'],
    fog: [0.04, 0.05, 0.045], fogDensity: 0.08, ambient: [0.07, 0.08, 0.075], sky: null,
  },
};

// 40 levels: [name, theme, layout]
export const LEVELS = [
  ['The Rusted Gate', 'dungeon', 'dungeon'], ['Cells of the Forgotten', 'dungeon', 'maze'], ['Torchlit Catacombs', 'dungeon', 'dungeon'],
  ['The Flooded Vault', 'cave', 'cave'], ['Hall of Chains', 'dungeon', 'dungeon'], ['The Ossuary Maze', 'crypt', 'maze'],
  ['Gallows Keep', 'dungeon', 'house'], ['Sunken Crypts', 'crypt', 'dungeon'], ['The Black Well', 'cave', 'cave'],
  ['Throne of the Iron Warden', 'dungeon', 'arena'],
  ['Ravenhurst Manor', 'manor', 'house'], ['The Grand Hall', 'manor', 'house'], ['Library of Whispers', 'manor', 'dungeon'],
  ['Servants\' Passages', 'manor', 'maze'], ['The Gallery of Faces', 'manor', 'house'], ['Wine Cellars', 'crypt', 'dungeon'],
  ['The Hedge Labyrinth', 'manor', 'maze'], ['Nursery of Nightmares', 'manor', 'house'], ['The Mausoleum', 'crypt', 'dungeon'],
  ['Nest of the Brood Queen', 'cave', 'arena'],
  ['Outpost Omega', 'tech', 'dungeon'], ['Reactor Access', 'tech', 'maze'], ['Bio-Labs', 'tech', 'house'],
  ['Cryo Storage', 'tech', 'dungeon'], ['The Toxic Sumps', 'tech', 'cave'], ['Command Bunker', 'tech', 'house'],
  ['Server Labyrinth', 'tech', 'maze'], ['Portal Foundry', 'tech', 'dungeon'], ['The Breach', 'hell', 'cave'],
  ['Sanctum of the Archlich', 'crypt', 'arena'],
  ['Gates of Torment', 'hell', 'dungeon'], ['River of Embers', 'hell', 'cave'], ['The Flesh Warrens', 'hell', 'maze'],
  ['Citadel of Bone', 'hell', 'house'], ['The Screaming Spires', 'hell', 'dungeon'], ['Pits of Despair', 'hell', 'cave'],
  ['Labyrinth of the Damned', 'hell', 'maze'], ['The Burning Cathedral', 'hell', 'house'], ['Doomstein\'s Antechamber', 'hell', 'dungeon'],
  ['The Final Doom', 'hell', 'arena'],
];

export const BOSS_OF_LEVEL = { 10: 'boss_golem', 20: 'boss_queen', 30: 'boss_lich', 40: 'boss_doom' };

// Ranks by experience.
export const RANKS = [
  [0, 'Recruit'], [500, 'Private'], [1500, 'Corporal'], [3000, 'Sergeant'], [6000, 'Lieutenant'], [10000, 'Captain'],
  [16000, 'Major'], [25000, 'Colonel'], [40000, 'General'], [60000, 'Wolf Marshal'], [90000, 'Doomslayer of Legend'],
];
export function rankFor(xp) {
  let r = RANKS[0][1];
  for (const [t, n] of RANKS) if (xp >= t) r = n;
  return r;
}
