export interface Account {
  id: string;
  type: "SAVINGS" | "CHECKING" | "LOAN";
  balance: number;
  status: "ACTIVE" | "FROZEN" | "CLOSED";
}

export interface Member {
  id: string;
  name: string;
  email: string;
  phone: string;
  address: string;
  joinDate: string;
  accounts: Account[];
}

export const members: Record<string, Member> = {
  "12345": {
    id: "12345",
    name: "Margaret J. Thompson",
    email: "m.thompson@example.com",
    phone: "555-0101",
    address: "742 Evergreen Terrace, Springfield, IL 62701",
    joinDate: "2018-03-14",
    accounts: [
      { id: "ACC-9001", type: "SAVINGS", balance: 14823.67, status: "ACTIVE" },
      { id: "ACC-9002", type: "CHECKING", balance: 3201.00, status: "ACTIVE" },
      { id: "ACC-9003", type: "LOAN", balance: -22500.00, status: "ACTIVE" },
    ],
  },
  "67890": {
    id: "67890",
    name: "Robert A. Nguyen",
    email: "r.nguyen@example.com",
    phone: "555-0188",
    address: "1600 Pennsylvania Ave NW, Washington, DC 20500",
    joinDate: "2021-07-22",
    accounts: [
      { id: "ACC-9010", type: "SAVINGS", balance: 5500.00, status: "ACTIVE" },
      { id: "ACC-9011", type: "CHECKING", balance: 800.50, status: "FROZEN" },
    ],
  },
};
