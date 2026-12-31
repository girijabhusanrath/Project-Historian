export class UserRepository {
  constructor(pool, usersTable) {
    this.pool = pool;
    this.usersTable = usersTable;
  }

  async findActiveByUserNameAndRole(userName, role) {
    const [rows] = await this.pool.execute(
      `SELECT user_name, password_hash, role, is_active, gender, position, dob, access_tabs, download_allowed
       FROM \`${this.usersTable}\`
       WHERE user_name = ? AND role = ? AND is_active = 1
       LIMIT 1`,
      [userName, role]
    );
    return rows[0] ?? null;
  }
}
