// Manage remote guests (friends who use this finder from their own computer; see src/guests.js).
//   npm run guest -- add "Sam" --profile=2   creates an invitation link bound to profile 2
//   npm run guest -- list                    shows guests and their profiles
//   npm run guest -- remove <id>             revokes a guest's link at once
import { addGuest, removeGuest, loadGuests, joinBase } from '../src/guests.js';
import { listProfiles } from '../src/profiles.js';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => (rest.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=');
const positional = rest.filter((a) => !a.startsWith('--'));
const profiles = listProfiles();
const profileName = (id) => profiles.find((p) => p.id === id)?.name || '(deleted profile)';
const showProfiles = () => console.log('Profiles:\n' + profiles.map((p) => `  ${p.id}  ${p.name}`).join('\n'));

try {
  if (cmd === 'add') {
    const name = positional[0];
    const profileId = Number(flag('profile'));
    if (!name || !profileId) { console.error('Usage: npm run guest -- add "<name>" --profile=<id>'); showProfiles(); process.exit(1); }
    if (!profiles.some((p) => p.id === profileId)) { console.error(`No profile with id ${profileId}.`); showProfiles(); process.exit(1); }
    const { guest, key } = addGuest({ name, profileId });
    console.log(`Added guest ${guest.name} (id ${guest.id}), who will only see the profile "${profileName(profileId)}".`);
    console.log('\nSend this invitation link privately. It is shown only once:\n');
    console.log(`  ${joinBase() || 'http://<your Tailscale address>:<port>'}/join?key=${key}\n`);
    if (!joinBase()) console.log('Neither GUEST_URL with GUEST_PORT nor REMOTE_HOST is set, so the server does not accept remote connections yet. See "Sharing with a friend" in the README.');
  } else if (cmd === 'list') {
    const guests = loadGuests();
    if (!guests.length) console.log('No guests.');
    for (const g of guests) console.log(`${g.id}  ${g.name.padEnd(20)} profile ${g.profileId} (${profileName(g.profileId)})  added ${g.createdAt.slice(0, 10)}`);
  } else if (cmd === 'remove') {
    if (!positional[0]) { console.error('Usage: npm run guest -- remove <id>   (ids are shown by: npm run guest -- list)'); process.exit(1); }
    removeGuest(positional[0]);
    console.log(`Removed guest ${positional[0]}. Their link stops working immediately.`);
  } else {
    console.log('Usage:\n  npm run guest -- add "<name>" --profile=<id>\n  npm run guest -- list\n  npm run guest -- remove <id>');
    process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
