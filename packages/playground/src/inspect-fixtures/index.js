// Page for test/e2e/inspectFixtures.js: writes hard-to-inspect values into an observable store,
// so they show up in the Changes tab of the devtools.
import * as mobx from 'mobx';
import { cases } from '../../../../test/fixtures/trickyValues';

const { makeObservable, observable, action } = mobx;

class Fixture {
  caseName = undefined;

  value = undefined;

  constructor() {
    makeObservable(this, {
      caseName: observable,
      value: observable.ref,
      mutate: action,
    });
  }

  // `observable.ref` keeps the value as it is, so the devtools see the raw fixture.
  mutate(caseName) {
    this.caseName = caseName;
    this.value = cases[caseName]();
  }
}

const fixture = new Fixture();

// Read by the e2e test to compare the panel with the real objects.
window.__fixture = fixture;
window.__mobx = mobx;

const root = document.querySelector('#root');
const select = document.createElement('select');
Object.keys(cases).forEach(name => {
  const option = document.createElement('option');
  option.value = name;
  option.textContent = name;
  select.appendChild(option);
});
const button = document.createElement('button');
button.textContent = 'mutate';
button.onclick = () => fixture.mutate(select.value);
root.append(select, button);
