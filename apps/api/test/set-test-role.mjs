// Change le rôle du compte de test. Usage : node --env-file=.env --env-file=.env.test test/set-test-role.mjs <role>
import { createClient } from '@supabase/supabase-js';
const role = process.argv[2];
if (!['user', 'support', 'editor', 'admin', 'super_admin'].includes(role)) { console.error('rôle invalide'); process.exit(1); }
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const { error } = await admin.from('profiles').update({ role }).eq('id', process.env.TEST_USER_ID);
console.log(error ? 'erreur: ' + error.message : `compte de test -> ${role}`);
