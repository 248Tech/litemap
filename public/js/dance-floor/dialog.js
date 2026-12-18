import { DANCE_FLOOR_PRODUCT as product, sizeDanceFloor } from './danceFloorSizer.js';
import { layoutFloor } from './floorLayout.js';
import { defaults, finishes, paintFloor, rampFeet } from './panels.js';

const size = settings => sizeDanceFloor(settings, { ...product, edgingWidth: rampFeet(settings) });
const number = (name, label) => `<label>${label}<input class="input" name="${name}" inputmode="decimal" maxlength="32"></label>`;
const select = (name, label, options) => `<label>${label}<select name="${name}">${Object.entries(options)
  .map(([id, text]) => `<option value="${id}">${text}</option>`).join('')}</select></label>`;
const tiles = Object.fromEntries(Object.keys(finishes).map(k => [k, k[0].toUpperCase() + k.slice(1)]));

export function openFloorSizer(current, apply, editing = false) {
  const initial = current?.danceFloor || defaults;
  const dialog = document.querySelector('#floor-dialog');
  dialog.innerHTML = `<form class="dialog-inner">
    <div class="dialog-head"><h2>Dance floor sizer</h2><span class="muted small">4 × 4 ft panels</span></div>
    <div class="df-layout">
      <div class="df-fields">
        ${number('guestCount', 'Guests')}
        ${select('crowdPreset', 'Crowd', { typical: 'Typical (40%)', danceHeavy: 'Dance-heavy (50%)', custom: 'Custom' })}
        ${number('customPercent', 'Dancing (%)')}
        ${number('spacePerDancer', 'Sq ft per dancer')}
        ${number('dancersOverride', 'Exact dancers (optional)')}
        <b>Clear space · optional</b>
        ${number('clearWidth', 'Width (ft)')}${number('clearLength', 'Length (ft)')}
        <b>Panel finish</b>
        ${select('pattern', 'Pattern', { checkerboard: 'Checkerboard', reverse: 'Reverse checkerboard', solid: 'Solid' })}
        ${select('edging', 'Edging', { none: 'None', silver: 'Silver ramp (6″)' })}
        ${select('tile', 'Primary', tiles)}${select('tileB', 'Secondary', tiles)}
      </div>
      <div class="df-preview">
        <canvas width="640" height="340" aria-label="Floor preview within available space"></canvas>
        <div aria-live="polite" class="df-result"></div>
        <div class="df-choices"></div>
      </div>
    </div>
    <div class="dialog-foot"><button type="button" class="btn">Cancel</button><span class="spacer"></span>
      <button class="btn primary" type="submit">${editing ? 'Apply to floor' : 'Place on map'}</button></div>
  </form>`;
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const canvas = form.querySelector('canvas');
  const result = form.querySelector('.df-result');
  const choices = form.querySelector('.df-choices');
  const submit = form.querySelector('[type=submit]');
  for (const [key, value] of Object.entries(initial)) fields[key].value = value;
  const alt = size(initial).alternate;
  const matchesAlternate = alt && Math.abs(current?.width - alt.installedWidth * 0.3048) < 0.001
    && Math.abs(current?.length - alt.installedLength * 0.3048) < 0.001;
  let choice = matchesAlternate ? 'alternate' : 'recommended', selection;
  function update() {
    const settings = Object.fromEntries(Object.keys(defaults).map(k => [k, fields[k].value.trim()]));
    fields.customPercent.parentElement.hidden = settings.crowdPreset !== 'custom';
    fields.tileB.disabled = settings.pattern === 'solid';
    const sized = size(settings);
    const floor = sized[choice];
    selection = null;
    choices.replaceChildren();
    submit.disabled = true;
    canvas.hidden = !floor;
    if (!floor) {
      result.textContent = sized.status === 'no-panel' ? rampFeet(settings) ? 'No panel fits with the ramp. Allow at least 5 × 5 ft.' : 'No full 4 × 4 ft panel fits.' : Object.values(sized.errors).join(' ');
      return;
    }
    const { sceneW, sceneL, originX, originY, cols, rows, showRoom } =
      layoutFloor(floor, product, settings.clearWidth, settings.clearLength);
    const g = canvas.getContext('2d');
    const scale = Math.min(620 / sceneW, 320 / sceneL);
    g.clearRect(0, 0, 640, 340);
    g.save();
    g.translate(320 - sceneW * scale / 2, 170 - sceneL * scale / 2);
    g.scale(scale, scale);
    if (showRoom) {
      g.fillStyle = '#8193ac55';
      g.fillRect(0, 0, sceneW, sceneL);
    }
    paintFloor(g, originX, originY, floor.installedWidth, floor.installedLength, cols, rows, settings, rampFeet(settings));
    g.restore();
    const limited = sized.status === 'limited';
    const capacity = choice === 'recommended' ? sized.capacity : Math.floor(floor.panelArea / sized.spacePerDancer);
    result.innerHTML = `<strong>${floor.width}′ × ${floor.length}′</strong>
      ${rampFeet(settings) ? `Installed with ramp · ${floor.installedWidth}′ × ${floor.installedLength}′<br>` : ''}
      ${cols} × ${rows} · ${floor.panels} panels · ${floor.panelArea} sq ft<br>
      ${sized.dancers} expected dancers · ${sized.targetArea} sq ft target<br>Capacity ≈ ${capacity} dancers
      ${limited ? `<p>Largest fit leaves room for ${sized.shortfall} fewer dancers than expected.</p>` : ''}`;
    if (sized.alternate) {
      for (const key of ['recommended', 'alternate']) {
        const option = sized[key];
        const button = document.createElement('button');
        button.className = 'btn sm' + (choice === key ? ' primary' : '');
        button.type = 'button';
        button.textContent = `${key === 'recommended' ? 'Recommended' : 'Narrower'} · ${option.width}′ × ${option.length}′`;
        button.onclick = () => { choice = key; update(); };
        choices.append(button);
      }
    }
    if (Math.max(floor.installedWidth, floor.installedLength) * 0.3048 > 10000) {
      result.append(' This exceeds the map size limit.');
      return;
    }
    selection = { width: floor.installedWidth * 0.3048, length: floor.installedLength * 0.3048, danceFloor: settings };
    submit.disabled = false;
  }
  form.oninput = e => {
    if (!['tile', 'tileB', 'pattern'].includes(e.target.name)) choice = 'recommended';
    update();
  };
  form.querySelector('[type=button]').onclick = () => dialog.close();
  form.onsubmit = e => {
    e.preventDefault();
    if (!selection) return;
    dialog.close();
    apply(selection);
  };
  update();
  dialog.showModal();
}
