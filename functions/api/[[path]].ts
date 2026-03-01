import { sql } from "@vercel/postgres";

interface Env {
  DB: D1Database;
  POSTGRES_URL?: string;
  VERCEL?: string;
}

// Database Abstraction for Cloudflare Functions
const dbInterface = {
  async query(db: D1Database, text: string, params: any[] = []) {
    const { results } = await db.prepare(text).bind(...params).all();
    return results;
  },
  async exec(db: D1Database, text: string) {
    await db.exec(text);
  },
  async get(db: D1Database, text: string, params: any[] = []) {
    const rows = await this.query(db, text, params);
    return rows[0];
  },
  async run(db: D1Database, text: string, params: any[] = []) {
    const result = await db.prepare(text).bind(...params).run();
    return { lastInsertRowid: result.meta.last_row_id || 0 };
  }
};

// Initialize database schema
async function initSchema(db: D1Database) {
  const schema = `
    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'employee',
      category TEXT
    );

    CREATE TABLE IF NOT EXISTS dtr_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      morning_in TEXT,
      morning_out TEXT,
      afternoon_in TEXT,
      afternoon_out TEXT,
      remarks TEXT,
      UNIQUE(employee_id, date)
    );
  `;
  await dbInterface.exec(db, schema);

  // Migrations
  try {
    const empInfo = await db.prepare("PRAGMA table_info(employees)").all();
    if (!empInfo.results.some((col: any) => col.name === 'category')) {
      await db.exec("ALTER TABLE employees ADD COLUMN category TEXT");
    }
    const recInfo = await db.prepare("PRAGMA table_info(dtr_records)").all();
    if (!recInfo.results.some((col: any) => col.name === 'remarks')) {
      await db.exec("ALTER TABLE dtr_records ADD COLUMN remarks TEXT");
    }
  } catch (err) {
    console.error("Migration failed", err);
  }
}

const jhsPersonnel = [
  "ABECIA, ANNABELLE M.", "BABAISON ADELINA H.", "BONACHITA, KAREN ROSE S.",
  "CABUSOG, CLOYD MARK M.", "NAMATA, MARIBETH O.", "TABALBA, IRFIL B.",
  "ROXAS, MARJON A.", "ROXAS, LUCIA A.", "MABILANGA, QUEENIE B.",
  "CHAVES, MINERVA MARDY R.", "TUDIO, MARIBEL S.", "ALON, JOANNIE S.",
  "LANO, GLAISA D.", "TROPEL, RACHEL ANN S.", "RABANES, APRIL ROSE C."
];

const shsPersonnel = [
  "WAMINAL DIVINA L.", "SARIGUMBA, SHERILL A.", "BACARRISAS, ELREGINE N.",
  "BADILLA, RAMIE A.", "PACUDAN, KEN ROJO A.", "ROXAS, JOANNA", "PACTURAN, DREXILE B."
];

const nonTeachingPersonnel = [
  "ALEGADO, CESARIO E.", "OWAB, PALMA ANA S.", "QUIPQUIPAN, ALEEN B.", "CAGAMPANG, CARYL L."
];

const employeeData = [
  ...jhsPersonnel.map(name => ({ name, category: 'JHS' })),
  ...shsPersonnel.map(name => ({ name, category: 'SHS' })),
  ...nonTeachingPersonnel.map(name => ({ name, category: 'NON_TEACHING' }))
];

async function seedData(db: D1Database) {
  // Ensure Admin/Developer
  await dbInterface.run(db,
    "INSERT INTO employees (name, username, password, role, category) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET username = EXCLUDED.username, password = EXCLUDED.password",
    ["Administrative Officer", "admin", "303991", "admin", "ADMIN"]
  );
  await dbInterface.run(db,
    "INSERT INTO employees (name, username, password, role, category) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET username = EXCLUDED.username, password = EXCLUDED.password",
    ["System Developer", "cmmc", "2662", "developer", "ADMIN"]
  );

  // Sync Employees
  for (const data of employeeData) {
    let firstName = '';
    if (data.name.includes(',')) {
      firstName = data.name.split(',')[1].trim().split(' ')[0];
    } else {
      const parts = data.name.trim().split(/\s+/);
      firstName = parts.length > 1 ? parts[1] : parts[0];
    }
    const username = firstName.toLowerCase();
    await dbInterface.run(db,
      "INSERT INTO employees (name, username, password, role, category) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO NOTHING",
      [data.name, username, "303991", "employee", data.category]
    );
  }

  // Final credential reset migration
  const allUsers = await dbInterface.query(db, "SELECT id, name, role FROM employees");
  for (const emp of (allUsers as any[])) {
    let newUsername = '';
    let newPassword = '303991';
    if (emp.role === 'admin') {
      newUsername = 'admin';
    } else if (emp.role === 'developer') {
      newUsername = 'cmmc';
      newPassword = '2662';
    } else {
      let firstName = '';
      if (emp.name.includes(',')) {
        firstName = emp.name.split(',')[1].trim().split(' ')[0];
      } else {
        const parts = emp.name.trim().split(/\s+/);
        firstName = parts.length > 1 ? parts[1] : parts[0];
      }
      newUsername = firstName.toLowerCase();
    }
    await dbInterface.run(db, "UPDATE employees SET username = ?, password = ? WHERE id = ?", [newUsername, newPassword, emp.id]);
  }
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // Initialize DB on first request
  await initSchema(env.DB);
  await seedData(env.DB);

  // Auth Helper
  const getAuthUser = async () => {
    const userId = request.headers.get('x-user-id');
    if (!userId) return null;
    return await dbInterface.get(env.DB, "SELECT * FROM employees WHERE id = ?", [userId]);
  };

  // CORS Headers
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, x-user-id",
  };

  if (method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // API Routes
    if (path === "/api/login" && method === "POST") {
      const { username, password } = await request.json() as any;
      const user = await dbInterface.get(env.DB, "SELECT * FROM employees WHERE LOWER(username) = LOWER(?) AND password = ?", [username, password]);
      if (user) {
        const { password, ...userWithoutPassword } = user as any;
        return Response.json(userWithoutPassword, { headers: corsHeaders });
      }
      return new Response(JSON.stringify({ error: "Invalid credentials" }), { status: 401, headers: corsHeaders });
    }

    const user = await getAuthUser();
    if (!user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: corsHeaders });
    }

    if (path === "/api/employees" && method === "GET") {
      const rows = await dbInterface.query(env.DB, "SELECT id, name, role, category, username FROM employees ORDER BY name ASC");
      return Response.json(rows, { headers: corsHeaders });
    }

    if (path === "/api/employees/update-credentials" && method === "POST") {
      if ((user as any).role !== 'developer') return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: corsHeaders });
      const { employeeId, newUsername, newPassword } = await request.json() as any;
      await dbInterface.run(env.DB, "UPDATE employees SET username = ?, password = ? WHERE id = ?", [newUsername, newPassword, employeeId]);
      return Response.json({ success: true }, { headers: corsHeaders });
    }

    if (path === "/api/employees/add" && method === "POST") {
      if ((user as any).role !== 'admin' && (user as any).role !== 'developer') return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: corsHeaders });
      const { name, category } = await request.json() as any;
      let firstName = name.includes(',') ? name.split(',')[1].trim().split(' ')[0] : (name.trim().split(/\s+/)[1] || name.trim().split(/\s+/)[0]);
      const username = firstName.toLowerCase();
      const result = await dbInterface.run(env.DB, "INSERT INTO employees (name, username, password, role, category) VALUES (?, ?, ?, ?, ?)", [name, username, "303991", "employee", category]);
      return Response.json({ success: true, id: result.lastInsertRowid }, { headers: corsHeaders });
    }

    if (path.startsWith("/api/records/month/") && method === "GET") {
      const parts = path.split("/");
      const year = parts[4];
      const month = parts[5];
      const datePrefix = `${year}-${month.padStart(2, '0')}%`;
      const query = (user as any).role === 'admin' 
        ? "SELECT r.*, e.name as employee_name FROM dtr_records r JOIN employees e ON r.employee_id = e.id WHERE r.date LIKE ?"
        : "SELECT r.*, e.name as employee_name FROM dtr_records r JOIN employees e ON r.employee_id = e.id WHERE r.date LIKE ? AND r.employee_id = ?";
      const params = (user as any).role === 'admin' ? [datePrefix] : [datePrefix, (user as any).id];
      const rows = await dbInterface.query(env.DB, query, params);
      return Response.json(rows, { headers: corsHeaders });
    }

    if (path.startsWith("/api/records/all/") && method === "GET") {
      if ((user as any).role !== 'admin') return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: corsHeaders });
      const parts = path.split("/");
      const year = parts[4];
      const month = parts[5];
      const datePrefix = `${year}-${month.padStart(2, '0')}%`;
      const rows = await dbInterface.query(env.DB, "SELECT r.*, e.name as employee_name, e.category FROM dtr_records r JOIN employees e ON r.employee_id = e.id WHERE r.date LIKE ?", [datePrefix]);
      return Response.json(rows, { headers: corsHeaders });
    }

    if (path.startsWith("/api/records/employee/") && method === "GET") {
      const parts = path.split("/");
      const employeeId = parts[4];
      const year = parts[5];
      const month = parts[6];
      if ((user as any).role !== 'admin' && (user as any).id !== Number(employeeId)) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: corsHeaders });
      const datePrefix = `${year}-${month.padStart(2, '0')}%`;
      const rows = await dbInterface.query(env.DB, "SELECT r.*, e.name as employee_name FROM dtr_records r JOIN employees e ON r.employee_id = e.id WHERE r.date LIKE ? AND r.employee_id = ?", [datePrefix, employeeId]);
      return Response.json(rows, { headers: corsHeaders });
    }

    if (path === "/api/records" && method === "POST") {
      const { employee_id, date, morning_in, morning_out, afternoon_in, afternoon_out, remarks } = await request.json() as any;
      if ((user as any).role !== 'admin' && (user as any).id !== Number(employee_id)) return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: corsHeaders });
      
      const sql = `INSERT INTO dtr_records (employee_id, date, morning_in, morning_out, afternoon_in, afternoon_out, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(employee_id, date) DO UPDATE SET
           morning_in = excluded.morning_in, morning_out = excluded.morning_out,
           afternoon_in = excluded.afternoon_in, afternoon_out = excluded.afternoon_out,
           remarks = excluded.remarks`;
      
      await dbInterface.run(env.DB, sql, [employee_id, date, morning_in, morning_out, afternoon_in, afternoon_out, remarks]);
      return Response.json({ success: true }, { headers: corsHeaders });
    }

    return new Response(JSON.stringify({ error: "Not Found" }), { status: 404, headers: corsHeaders });

  } catch (error: any) {
    console.error(error);
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: corsHeaders });
  }
};
