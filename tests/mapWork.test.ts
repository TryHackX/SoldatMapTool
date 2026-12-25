import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanMapWorks, worksOf } from '../src/shared/mapWork';

test('what the program did with a map is told by the pictures inside it and by its name', () => {
  const rows: Array<[string, string[], string[]]> = [
    // Merged layers, as the workshop writes them and as a clean archive renames them, also in a map that was renamed since
    ['ctf_hue_o', ['tree.png', 'ctf_hue_o_b1.png'], ['merged']], ['tw_village', ['s_tw_village_o_b1_0j63u9gj2ri8c.png'], ['merged']], ['ctf_x_a', ['ctf_x_a_m3_2.png'], ['merged']],
    ['ctf_hue_o_f_o', ['ctf_hue_o_f_o_f1.PNG'], ['merged', 'fixed']],
    // Pictures and names that only look alike
    ['ctf__roy_s_r_o', ['s_m79_2yyrk5ux5nd9c.png', 's_stump_m0_0zehuhruz01rq.png', 's_bs_fndtion_b_b4_1_3tu2g1q7xfeny.png'], []],
    ['ctf_de_rats_f', ['a.png'], ['fixed']], ['CTF_Office_F', [], ['fixed']], ['ctf_office_f_o', [], ['fixed']], ['wa_capture_the_f', [], []], ['abstract_f_2e8a8', [], ['renamed']], ['ctf_elf', [], []],
    ['ctf_ex1_7aa8e487', [], ['renamed']], ['battlegrou_47222', [], ['renamed']], ['ctf_dust_2004', [], []],
  ];
  for (const [name, pictures, works] of rows) assert.deepEqual(worksOf(name, pictures.join('\n')), works, name);
  assert.deepEqual(cleanMapWorks(['renamed', 'merged', 'nonsense', 'merged']), ['merged', 'renamed']);
  assert.deepEqual([cleanMapWorks('merged'), cleanMapWorks(undefined)], [[], []]);
});
