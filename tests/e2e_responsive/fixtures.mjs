// Realistic Arabic sample ERP fixtures for network-level CDP mocking.
// Strictly free of embedded credentials or secret tokens.

export function createErpFixtures() {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const currentMonth = today.slice(0, 7);
  const isoNow = now.toISOString();
  const oldExpiredDate = '2025-01-15T10:00:00.000Z';

  const users = [
    {
      id: 'u_admin',
      username: 'admin',
      fullName: 'عمار المدير العام',
      role: 'admin',
      department: 'all',
      jobTitle: 'المدير العام',
      isActive: true,
      hasPassword: true,
      permissions: [
        'view',
        'create',
        'edit',
        'delete',
        'print',
        'export',
        'manage_finance',
        'close_shift',
        'manage_users',
        'manage_settings'
      ],
      createdAt: '2026-01-01T09:00:00.000Z'
    },
    {
      id: 'u_cust_1',
      username: 'ahmed_cust',
      fullName: 'أحمد محمود السعيد',
      role: 'employee',
      department: 'customers',
      jobTitle: 'مسؤول شحن وخدمة عملاء',
      isActive: true,
      hasPassword: true,
      permissions: ['view', 'create', 'edit', 'print'],
      createdAt: '2026-02-01T09:00:00.000Z'
    },
    {
      id: 'u_fin_1',
      username: 'mustafa_fin',
      fullName: 'مصطفى عبد الرحمن',
      role: 'employee',
      department: 'finance',
      jobTitle: 'محاسب مالي أول',
      isActive: true,
      hasPassword: true,
      permissions: ['view', 'create', 'edit', 'print', 'manage_finance'],
      createdAt: '2026-02-10T09:00:00.000Z'
    }
  ];

  const customers = [
    {
      id: 'cust_1',
      code: 'C-1001',
      name: 'محمد أحمد عبد الله المصري — عميل VIP دائم منذ تأسيس المنصة',
      phone: '01011223344',
      profileType: 'regular',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'JKR-M1001',
      referralWalletBalance: 120,
      totalReferralCommissionEarned: 350,
      cashbackRate: 2.0,
      cashbackBalance: 185.5,
      totalCashbackEarned: 640,
      balance: 450,
      accountBalance: 450,
      totalSpent: 14500,
      totalSpentUSD: 290,
      totalOrders: 18,
      maxSingleOrderAmount: 2200,
      loyaltyTier: 'gold',
      purchasingPower: 'strong',
      lifetimeSpendingTier: 'silver',
      favoriteGame: 'ببجي موبايل',
      lastPurchaseDate: isoNow,
      notes: 'يفضل الدفع عبر فودافون كاش وإرسال الفاتورة صورة على واتساب',
      isArchived: false,
      notesCount: 2,
      ticketsCount: 4,
      createdAt: oldExpiredDate,
      updatedAt: isoNow
    },
    {
      id: 'cust_2',
      code: 'C-1002',
      name: 'سارة خالد العتيبي',
      phone: '01122334455',
      profileType: 'partner',
      source: 'telegram',
      status: 'active',
      isFrozen: false,
      customCommissionRate: 3.0,
      firstMonthCommissionRate: 4.0,
      lifetimeCommissionRate: 1.5,
      monthlyTargetCount: 5,
      monthlyReferredCount: 7,
      partnerWarningCount: 0,
      referralCode: 'JKR-P1002',
      referralWalletBalance: 680,
      totalReferralCommissionEarned: 1920,
      cashbackRate: 1.5,
      cashbackBalance: 95,
      totalCashbackEarned: 410,
      balance: 0,
      accountBalance: -150,
      totalSpent: 8400,
      totalSpentUSD: 168,
      totalOrders: 11,
      maxSingleOrderAmount: 1800,
      loyaltyTier: 'silver',
      purchasingPower: 'medium',
      lifetimeSpendingTier: 'silver',
      favoriteGame: 'فري فاير',
      lastPurchaseDate: isoNow,
      isArchived: false,
      notesCount: 1,
      ticketsCount: 2,
      createdAt: '2026-04-01T10:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'cust_3',
      code: 'C-1003',
      name: 'متجر النور للألعاب والبطاقات الرقمية',
      phone: '01233445566',
      shopName: 'سنتر النور جيمز',
      shopAddress: 'شارع الجمهورية، المنصورة',
      profileType: 'shop',
      source: 'facebook',
      status: 'active',
      isFrozen: false,
      monthlyReferredCount: 3,
      partnerWarningCount: 0,
      referralCode: 'JKR-S1003',
      referredByCode: 'JKR-P1002',
      referrerId: 'cust_2',
      referrerName: 'سارة خالد العتيبي',
      referralWalletBalance: 240,
      totalReferralCommissionEarned: 540,
      cashbackRate: 1.0,
      cashbackBalance: 320,
      totalCashbackEarned: 980,
      balance: 1200,
      accountBalance: 1200,
      totalSpent: 32000,
      totalSpentUSD: 640,
      totalOrders: 42,
      maxSingleOrderAmount: 5200,
      loyaltyTier: 'vip',
      purchasingPower: 'whale',
      lifetimeSpendingTier: 'gold',
      favoriteGame: 'ببجي موبايل',
      lastPurchaseDate: isoNow,
      isArchived: false,
      notesCount: 1,
      ticketsCount: 3,
      createdAt: '2026-03-10T10:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'cust_4',
      code: 'C-1004',
      name: 'كريم ستريمر جيمينج',
      phone: '01555667788',
      profileType: 'influencer',
      source: 'tiktok',
      status: 'active',
      isFrozen: false,
      customCommissionRate: 2.5,
      monthlyReferredCount: 12,
      partnerWarningCount: 0,
      referralCode: 'KAREEM-VIP',
      referralWalletBalance: 450,
      totalReferralCommissionEarned: 1200,
      cashbackRate: 2.0,
      cashbackBalance: 60,
      totalCashbackEarned: 210,
      balance: 0,
      accountBalance: 0,
      totalSpent: 4900,
      totalSpentUSD: 98,
      totalOrders: 6,
      maxSingleOrderAmount: 1100,
      loyaltyTier: 'normal',
      purchasingPower: 'medium',
      lifetimeSpendingTier: 'bronze',
      favoriteGame: 'فري فاير',
      lastPurchaseDate: isoNow,
      isArchived: false,
      notesCount: 0,
      ticketsCount: 1,
      createdAt: oldExpiredDate,
      updatedAt: isoNow
    }
  ];

  const customerNotes = [
    {
      id: 'cn_1',
      customerId: 'cust_1',
      authorName: 'عمار المدير العام',
      authorRole: 'admin',
      content: 'عميل مميز ملتزم بالتحويل الفوري ويفضل باقات الشدات الكبيرة',
      type: 'general',
      createdAt: isoNow
    }
  ];

  const storeWallets = [
    {
      id: 'w_profits',
      name: 'محفظة الأرباح الصافية',
      type: 'profits',
      currency: 'EGP',
      balance: 8450,
      controlledBy: 'owner',
      allowWithdrawal: true,
      isSystemWallet: true,
      systemType: 'profits',
      treasuryKind: 'profits',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'w_cashback',
      name: 'محفظة التزام الكاش باك',
      type: 'trust',
      currency: 'EGP',
      balance: 660.5,
      controlledBy: 'owner',
      allowWithdrawal: false,
      isSystemWallet: true,
      systemType: 'cashback',
      treasuryKind: 'cashback',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'w_referrals',
      name: 'محفظة عمولات الإحالة',
      type: 'trust',
      currency: 'EGP',
      balance: 1490,
      controlledBy: 'owner',
      allowWithdrawal: false,
      isSystemWallet: true,
      systemType: 'referrals',
      treasuryKind: 'referrals',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'w_trust',
      name: 'محفظة الأمانات والرصيد الدائن',
      type: 'trust',
      currency: 'EGP',
      balance: 1650,
      controlledBy: 'owner',
      allowWithdrawal: false,
      isSystemWallet: true,
      systemType: 'trust',
      treasuryKind: 'trust',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'w_operating_expenses',
      name: 'محفظة مصاريف التشغيل',
      type: 'operating',
      currency: 'EGP',
      balance: 920,
      controlledBy: 'owner',
      allowWithdrawal: true,
      isSystemWallet: true,
      systemType: 'operating_expenses',
      treasuryKind: 'operating_expenses',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'w_vf_1',
      name: 'فودافون كاش الرئيسية',
      type: 'operating',
      currency: 'EGP',
      balance: 18500,
      accountNumber: '01099887766',
      dailyLimit: 60000,
      dailyIncome: 4200,
      monthlyLimit: 200000,
      monthlyIncome: 45000,
      monthlyWithdrawn: 12000,
      totalReceived: 65000,
      controlledBy: 'employee_manager',
      allowWithdrawal: true,
      status: 'active',
      numbers: [
        {
          id: 'wn_1',
          walletId: 'w_vf_1',
          phoneNumber: '01099887766',
          accountHolderName: 'عمار فودافون أساسي',
          dailyLimit: 60000,
          dailyReceived: 4200,
          monthlyLimit: 200000,
          monthlyReceived: 45000,
          monthlyWithdrawn: 12000,
          currentBalance: 18500,
          status: 'active',
          isPrimary: true,
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'w_instapay_1',
      name: 'إنستاباي التشغيلية',
      type: 'operating',
      currency: 'EGP',
      balance: 24300,
      accountNumber: 'jkr@instapay',
      dailyLimit: 100000,
      dailyIncome: 5800,
      monthlyLimit: 500000,
      monthlyIncome: 89000,
      controlledBy: 'owner',
      allowWithdrawal: true,
      status: 'active',
      numbers: [
        {
          id: 'wn_2',
          walletId: 'w_instapay_1',
          phoneNumber: '01188776655',
          accountHolderName: 'حساب إنستاباي الرسمي',
          dailyLimit: 100000,
          dailyReceived: 5800,
          monthlyLimit: 500000,
          monthlyReceived: 89000,
          monthlyWithdrawn: 20000,
          currentBalance: 24300,
          status: 'active',
          isPrimary: true,
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'w_inv_gp',
      name: 'محفظة بضاعة جوجل بلاي JKR',
      type: 'inventory',
      currency: 'USD',
      balance: 420,
      pointsBalance: 8400,
      controlledBy: 'owner',
      allowWithdrawal: false,
      status: 'active',
      fifoLots: [
        {
          id: 'lot_1',
          lotNumber: 'FIFO-2026-001',
          walletId: 'w_inv_gp',
          unitsDeposited: 10000,
          remainingUnits: 8400,
          costPerUnitUSD: 0.05,
          costPerUnitEGP: 2.5,
          exchangeRateUsed: 50,
          totalPaidUSD: 500,
          date: today,
          notes: 'دفعة رصيد افتتاحية',
          createdAt: isoNow
        }
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'w_usdt_main',
      name: 'الخزينة الدولارية USDT',
      type: 'usdt',
      currency: 'USD',
      balance: 1250,
      controlledBy: 'owner',
      allowWithdrawal: true,
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    }
  ];

  const storeWalletTransactions = [
    {
      id: 'swt_1',
      walletId: 'w_vf_1',
      walletName: 'فودافون كاش الرئيسية',
      type: 'deposit',
      sourceType: 'ticket',
      amount: 1050,
      currency: 'EGP',
      balanceBefore: 17450,
      balanceAfter: 18500,
      referenceId: 'tkt_1',
      referenceNumber: 'JKR-2026-1001',
      description: 'تحصيل تذكرة شحن ببجي موبايل 660 شدة',
      performedBy: 'أحمد محمود السعيد',
      createdAt: isoNow
    },
    {
      id: 'swt_2',
      walletId: 'w_inv_gp',
      walletName: 'محفظة بضاعة جوجل بلاي JKR',
      type: 'purchase',
      sourceType: 'ticket',
      amount: -50,
      pointsAmount: -1000,
      currency: 'USD',
      balanceBefore: 470,
      balanceAfter: 420,
      referenceId: 'tkt_1',
      referenceNumber: 'JKR-2026-1001',
      description: 'خصم تكلفة شحن تذكرة JKR-2026-1001',
      performedBy: 'النظام الآلي',
      createdAt: isoNow
    }
  ];

  const gamesTree = [
    {
      id: 'g_pubg',
      name: 'ببجي موبايل (PUBG Mobile)',
      code: 'PUBG',
      icon: '🎯',
      publisher: 'Krafton / Level Infinite',
      cashbackEnabled: true,
      referralEnabled: true,
      isActive: true,
      sections: [
        {
          id: 'sec_pubg_uc',
          gameId: 'g_pubg',
          name: 'شحن شدات عالمي مباشر (Global UC)',
          isActive: true,
          productsCount: 2,
          groups: [
            {
              id: 'grp_pubg_std',
              gameId: 'g_pubg',
              sectionId: 'sec_pubg_uc',
              name: 'الباقات الأساسية السريعة',
              isActive: true,
              productsCount: 2
            }
          ]
        }
      ],
      groups: [
        {
          id: 'grp_pubg_std',
          gameId: 'g_pubg',
          sectionId: 'sec_pubg_uc',
          name: 'الباقات الأساسية السريعة',
          isActive: true,
          productsCount: 2
        }
      ],
      products: [
        {
          id: 'prod_pubg_60',
          gameId: 'g_pubg',
          gameName: 'ببجي موبايل (PUBG Mobile)',
          sectionId: 'sec_pubg_uc',
          sectionName: 'شحن شدات عالمي مباشر (Global UC)',
          groupId: 'grp_pubg_std',
          groupName: 'الباقات الأساسية السريعة',
          name: '60 شدة ببجي موبايل شحن فوري عبر الآيدي',
          sku: 'PUBG-60UC',
          costUSD: 0.9,
          fixedCostPerOrder: 2,
          profitMarginPercent: 10,
          partnerCommissionPercent: 3,
          cashbackPercent: 1.5,
          calculatedPriceEGP: 55,
          dealerPriceEGP: 50,
          firstOrderCostPriceEGP: 47,
          costPriceEGP: 45,
          walletTypeId: 'w_inv_gp',
          primaryWalletId: 'w_inv_gp',
          isActive: true,
          createdAt: isoNow
        },
        {
          id: 'prod_pubg_660',
          gameId: 'g_pubg',
          gameName: 'ببجي موبايل (PUBG Mobile)',
          sectionId: 'sec_pubg_uc',
          sectionName: 'شحن شدات عالمي مباشر (Global UC)',
          groupId: 'grp_pubg_std',
          groupName: 'الباقات الأساسية السريعة',
          name: '660 شدة ببجي موبايل + 60 هدية موسمية',
          sku: 'PUBG-660UC',
          costUSD: 9.2,
          fixedCostPerOrder: 5,
          profitMarginPercent: 9,
          partnerCommissionPercent: 3,
          cashbackPercent: 1.5,
          calculatedPriceEGP: 525,
          dealerPriceEGP: 490,
          firstOrderCostPriceEGP: 465,
          costPriceEGP: 460,
          walletTypeId: 'w_inv_gp',
          primaryWalletId: 'w_inv_gp',
          isActive: true,
          createdAt: isoNow
        }
      ]
    },
    {
      id: 'g_ff',
      name: 'فري فاير (Free Fire)',
      code: 'FF',
      icon: '🔥',
      publisher: 'Garena',
      cashbackEnabled: true,
      referralEnabled: true,
      isActive: true,
      sections: [
        {
          id: 'sec_ff_dia',
          gameId: 'g_ff',
          name: 'جواهر فري فاير بالآيدي',
          isActive: true,
          productsCount: 1,
          groups: []
        }
      ],
      groups: [],
      products: [
        {
          id: 'prod_ff_1080',
          gameId: 'g_ff',
          gameName: 'فري فاير (Free Fire)',
          sectionId: 'sec_ff_dia',
          sectionName: 'جواهر فري فاير بالآيدي',
          name: 'شحن 1080 جوهرة فري فاير شامل البونص',
          sku: 'FF-1080',
          costUSD: 9.5,
          fixedCostPerOrder: 5,
          profitMarginPercent: 8,
          partnerCommissionPercent: 2.5,
          cashbackPercent: 1.0,
          calculatedPriceEGP: 540,
          dealerPriceEGP: 505,
          firstOrderCostPriceEGP: 480,
          costPriceEGP: 475,
          walletTypeId: 'w_inv_gp',
          primaryWalletId: 'w_inv_gp',
          isActive: true,
          createdAt: isoNow
        }
      ]
    }
  ];

  const firstShippingGameTree = [
    {
      ...gamesTree[0],
      id: 'fs_g_pubg',
      name: 'ببجي أول شحنة (عرض ترحيبي)',
      products: [
        {
          ...gamesTree[0].products[0],
          id: 'fs_prod_pubg_60',
          gameId: 'fs_g_pubg',
          calculatedPriceEGP: 47
        }
      ]
    }
  ];

  const tickets = [
    {
      id: 'tkt_1',
      ticketNumber: 'JKR-2026-1001',
      department: 'customers',
      customerId: 'cust_1',
      customerName: 'محمد أحمد عبد الله المصري — عميل VIP دائم منذ تأسيس المنصة',
      customerPhone: '01011223344',
      ticketType: 'regular',
      platformSource: 'whatsapp',
      items: [
        {
          id: 'ti_1',
          gameId: 'g_pubg',
          gameName: 'ببجي موبايل (PUBG Mobile)',
          sectionId: 'sec_pubg_uc',
          sectionName: 'شحن شدات عالمي مباشر',
          productId: 'prod_pubg_660',
          productName: '660 شدة ببجي موبايل + 60 هدية موسمية',
          playerGameId: '5148892031',
          quantity: 2,
          unitPrice: 525,
          totalPrice: 1050,
          costPrice: 920,
          fixedCostEGP: 10,
          cashbackPercent: 1.5,
          cashbackAmountEGP: 15.75,
          referralPercent: 0,
          referralAmountEGP: 0,
          netProfitEGP: 104.25,
          walletTypeId: 'w_inv_gp',
          consumedWalletId: 'w_inv_gp',
          consumedWalletName: 'محفظة بضاعة جوجل بلاي JKR'
        }
      ],
      gameName: 'ببجي موبايل (PUBG Mobile)',
      gameSection: 'شحن شدات عالمي مباشر',
      gameProductName: '660 شدة ببجي موبايل + 60 هدية موسمية',
      playerGameId: '5148892031',
      requiredAmount: 1050,
      totalProductsAmount: 1050,
      totalCostAmount: 920,
      totalProfitMargin: 130,
      receivedAmount: 1050,
      overpaymentAmount: 0,
      paymentWallet: 'فودافون كاش الرئيسية',
      paymentWalletId: 'w_vf_1',
      paymentWalletNumberId: 'wn_1',
      paymentReceivedPhone: '01099887766',
      paymentGateway: 'Vodafone Cash',
      senderPhoneNumber: '01011223344',
      transferReferenceNumber: 'VF-998811',
      netProfit: 104.25,
      netProfitEGP: 104.25,
      fixedCostEGP: 10,
      cashbackUsed: 0,
      cashbackEarned: 15.75,
      status: 'completed',
      assignedTo: 'أحمد محمود السعيد',
      customerRating: 5,
      stockDeducted: true,
      profitSynced: true,
      cashbackSynced: true,
      createdAt: isoNow,
      updatedAt: isoNow
    },
    {
      id: 'tkt_2',
      ticketNumber: 'JKR-2026-1002',
      department: 'customers',
      customerId: 'cust_3',
      customerName: 'متجر النور للألعاب والبطاقات الرقمية',
      customerPhone: '01233445566',
      ticketType: 'regular',
      platformSource: 'facebook',
      items: [
        {
          id: 'ti_2',
          gameId: 'g_ff',
          gameName: 'فري فاير (Free Fire)',
          productId: 'prod_ff_1080',
          productName: 'شحن 1080 جوهرة فري فاير شامل البونص',
          playerGameId: '209441882',
          quantity: 1,
          unitPrice: 540,
          totalPrice: 540,
          costPrice: 475
        }
      ],
      gameName: 'فري فاير (Free Fire)',
      gameSection: 'جواهر فري فاير بالآيدي',
      gameProductName: 'شحن 1080 جوهرة فري فاير شامل البونص',
      playerGameId: '209441882',
      requiredAmount: 540,
      totalProductsAmount: 540,
      totalCostAmount: 475,
      totalProfitMargin: 65,
      receivedAmount: 540,
      overpaymentAmount: 0,
      paymentWallet: 'إنستاباي التشغيلية',
      paymentWalletId: 'w_instapay_1',
      paymentGateway: 'InstaPay',
      cashbackUsed: 0,
      status: 'new',
      assignedTo: 'أحمد محمود السعيد',
      createdAt: isoNow,
      updatedAt: isoNow
    },
    {
      id: 'tkt_3',
      ticketNumber: 'JKR-2026-1003',
      department: 'customers',
      customerId: 'cust_2',
      customerName: 'سارة خالد العتيبي',
      customerPhone: '01122334455',
      ticketType: 'first_shipping',
      platformSource: 'telegram',
      items: [
        {
          id: 'ti_3',
          gameId: 'g_pubg',
          gameName: 'ببجي موبايل (PUBG Mobile)',
          productId: 'prod_pubg_60',
          productName: '60 شدة ببجي موبايل شحن فوري عبر الآيدي',
          playerGameId: '588332110',
          quantity: 1,
          unitPrice: 55,
          totalPrice: 55,
          costPrice: 45
        }
      ],
      gameName: 'ببجي موبايل (PUBG Mobile)',
      gameSection: 'شحن شدات عالمي مباشر',
      gameProductName: '60 شدة ببجي موبايل شحن فوري عبر الآيدي',
      playerGameId: '588332110',
      requiredAmount: 55,
      totalProductsAmount: 55,
      totalCostAmount: 45,
      totalProfitMargin: 10,
      receivedAmount: 55,
      overpaymentAmount: 0,
      paymentWallet: 'فودافون كاش الرئيسية',
      paymentWalletId: 'w_vf_1',
      paymentGateway: 'Vodafone Cash',
      cashbackUsed: 0,
      status: 'in_progress',
      operationMode: 'reservation',
      isReservation: true,
      scheduledDeliveryDate: today,
      scheduledDeliveryTime: '22:00',
      assignedTo: 'أحمد محمود السعيد',
      createdAt: isoNow,
      updatedAt: isoNow
    },
    {
      id: 'tkt_4',
      ticketNumber: 'JKR-2026-1004',
      department: 'customers',
      customerId: 'cust_4',
      customerName: 'كريم ستريمر جيمينج',
      customerPhone: '01555667788',
      ticketType: 'regular',
      platformSource: 'tiktok',
      items: [
        {
          id: 'ti_4',
          gameId: 'g_ff',
          gameName: 'فري فاير (Free Fire)',
          productId: 'prod_ff_1080',
          productName: 'شحن 1080 جوهرة فري فاير',
          playerGameId: '99123456',
          quantity: 1,
          unitPrice: 540,
          totalPrice: 540,
          costPrice: 475
        }
      ],
      gameName: 'فري فاير (Free Fire)',
      gameSection: 'جواهر فري فاير بالآيدي',
      gameProductName: 'شحن 1080 جوهرة فري فاير',
      playerGameId: '99123456',
      requiredAmount: 540,
      totalProductsAmount: 540,
      totalCostAmount: 475,
      totalProfitMargin: 65,
      receivedAmount: 500,
      overpaymentAmount: 0,
      shortageAmount: 40,
      paymentWallet: 'فودافون كاش الرئيسية',
      paymentWalletId: 'w_vf_1',
      paymentGateway: 'Vodafone Cash',
      cashbackUsed: 0,
      status: 'problem',
      assignedTo: 'أحمد محمود السعيد',
      createdAt: isoNow,
      updatedAt: isoNow
    }
  ];

  const coupons = [
    {
      id: 'cpn_1',
      title: 'كوبون افتتاح الموسم الجديد',
      code: 'JKR2026',
      type: 'seasonal',
      discountType: 'percentage',
      discountValue: 10,
      maxDiscountLimit: 50,
      allocatedQuantityBudget: 5000,
      maxUsageTotal: 100,
      maxUsagePerCustomer: 2,
      currentUsageCount: 14,
      expiryDate: '2026-12-31',
      isActive: true,
      status: 'active',
      targetAudience: 'all',
      applicableGameId: 'all',
      createdAt: isoNow
    },
    {
      id: 'cpn_2',
      title: 'كوبون تعويض خاص للعميل محمد المصري',
      code: 'COMP-1001',
      type: 'single_use',
      singleUseType: 'customer_specific',
      targetCustomerId: 'cust_1',
      targetCustomerCode: 'C-1001',
      discountType: 'fixed_amount',
      discountValue: 25,
      maxUsageTotal: 1,
      currentUsageCount: 0,
      isActive: true,
      status: 'active',
      targetAudience: 'customers',
      applicableGameId: 'all',
      createdAt: isoNow
    }
  ];

  const safeTransactions = [
    {
      id: 'st_1',
      type: 'cash_in',
      amount: 50000,
      balanceAfter: 50000,
      category: 'capital',
      description: 'رأس المال الافتتاحي للخزينة المركزية',
      performedBy: 'عمار المدير العام',
      currency: 'EGP',
      createdAt: '2026-01-01T10:00:00.000Z'
    },
    {
      id: 'st_2',
      type: 'cash_in',
      amount: 1250,
      balanceAfter: 51250,
      balanceAfterUSD: 1250,
      category: 'sales',
      description: 'تحصيل إيرادات شحن يومية',
      performedBy: 'مصطفى عبد الرحمن',
      currency: 'EGP',
      createdAt: isoNow
    }
  ];

  const expenses = [
    {
      id: 'exp_1',
      expenseNumber: 'EXP-2026-01',
      title: 'فاتورة إنترنت فائق السرعة للمكتب الرئيسي',
      category: 'utilities',
      amount: 850,
      currency: 'EGP',
      paidFromVault: true,
      paymentMethod: 'نقدية من الخزنة',
      department: 'قسم الزبائن (المفرق)',
      approvedBy: 'عمار المدير العام',
      date: today,
      createdAt: isoNow,
      isArchived: false
    }
  ];

  const debts = [
    {
      id: 'debt_1',
      partyType: 'supplier',
      partyName: 'مؤسسة الخليج للبطاقات الرقمية',
      partyPhone: '01000998877',
      debtType: 'payable',
      category: 'general',
      currency: 'EGP',
      totalAmount: 15000,
      paidAmount: 5000,
      remainingAmount: 10000,
      dueDate: '2026-12-25',
      status: 'partially_paid',
      notes: 'دفعة توريد بطاقات جوجل بلاي',
      installments: [
        {
          id: 'inst_1',
          debtId: 'debt_1',
          amount: 5000,
          currency: 'EGP',
          paymentDate: today,
          paidBy: 'مصطفى عبد الرحمن',
          receiptNumber: 'REC-101',
          paymentMethod: 'تحويل بنكي',
          createdAt: isoNow
        }
      ],
      createdAt: isoNow,
      isArchived: false
    },
    {
      id: 'debt_2',
      partyType: 'customer',
      partyName: 'سارة خالد العتيبي',
      partyPhone: '01122334455',
      partyId: 'cust_2',
      debtType: 'receivable',
      category: 'general',
      currency: 'EGP',
      totalAmount: 150,
      paidAmount: 0,
      remainingAmount: 150,
      dueDate: '2026-12-20',
      status: 'unpaid',
      installments: [],
      createdAt: isoNow,
      isArchived: false
    }
  ];

  const employees = [
    {
      id: 'emp_1',
      code: 'EMP-01',
      fullName: 'أحمد محمود السعيد',
      phone: '01022334455',
      department: 'قسم الزبائن (المفرق)',
      jobTitle: 'مسؤول شحن وخدمة عملاء',
      baseSalary: 6500,
      hireDate: '2026-01-15',
      status: 'active',
      advances: [],
      incentives: [],
      attachments: [],
      createdAt: '2026-01-15T09:00:00.000Z'
    },
    {
      id: 'emp_2',
      code: 'EMP-02',
      fullName: 'مصطفى عبد الرحمن',
      phone: '01033445566',
      department: 'قسم المالية والحسابات',
      jobTitle: 'محاسب مالي أول',
      baseSalary: 8500,
      hireDate: '2026-01-20',
      status: 'active',
      advances: [],
      incentives: [],
      attachments: [],
      createdAt: '2026-01-20T09:00:00.000Z'
    }
  ];

  const attendance = [
    {
      id: 'att_1',
      employeeId: 'emp_1',
      employeeName: 'أحمد محمود السعيد',
      date: today,
      status: 'present',
      checkInTime: '09:00',
      hoursWorked: 8,
      createdAt: isoNow
    }
  ];

  const salaries = [
    {
      id: 'sal_1',
      employeeId: 'emp_1',
      employeeName: 'أحمد محمود السعيد',
      month: currentMonth,
      baseSalary: 6500,
      bonuses: 500,
      deductions: 0,
      netSalary: 7000,
      isPaid: false,
      createdAt: isoNow
    }
  ];

  const settlements = [
    {
      id: 'set_1',
      shiftNumber: 'SH-2026-001',
      employeeId: 'emp_1',
      employeeName: 'أحمد محمود السعيد',
      department: 'customers',
      startTime: `${today}T09:00:00.000Z`,
      endTime: `${today}T17:00:00.000Z`,
      expectedCash: 1050,
      actualCash: 1050,
      difference: 0,
      status: 'verified',
      totalRevenue: 1050,
      totalCost: 920,
      totalProfit: 130,
      usdtRate: 50,
      profitInUSDT: 2.6,
      createdAt: isoNow
    }
  ];

  const balanceWithdrawals = [
    {
      id: 'bw_1',
      ticketNumber: 'WD-2026-01',
      partyId: 'cust_1',
      partyCode: 'C-1001',
      partyName: 'محمد أحمد عبد الله المصري',
      partyPhone: '01011223344',
      recipientPhone: '01011223344',
      partyType: 'customer',
      walletSource: 'accountBalance',
      amount: 200,
      totalAmount: 200,
      items: [
        {
          walletType: 'main',
          walletName: 'المحفظة الأساسية',
          amount: 200
        }
      ],
      status: 'completed',
      paymentMethod: 'Vodafone Cash',
      performedBy: 'مصطفى عبد الرحمن',
      recordedBy: 'مصطفى عبد الرحمن',
      createdAt: isoNow
    }
  ];

  const merchants = [
    {
      id: 'merch_1',
      code: 'M-101',
      name: 'شركة النخبة لتوريد البطاقات الرقمية',
      companyName: 'مجموعة النخبة التجارية',
      city: 'المنصورة',
      country: 'مصر',
      phone: '01066778899',
      type: 'supplier',
      status: 'active',
      balance: -10000,
      creditLimit: 50000,
      totalPurchases: 85000,
      totalSales: 0,
      totalPayments: 75000,
      invoicesCount: 2,
      trustScore: 91,
      trustData: {
        score: 91,
        tier: 'gold',
        tierLabel: 'مورد ذهبي موثوق',
        badge: 'Gold Supplier',
        trend: 'up',
        trendPercentage: 4.5,
        lastChangeReason: 'التزام ممتاز بمواعيد التسليم وجودة الأكواد',
        positiveDrivers: ['سرعة تسليم الأكواد', 'استقرار الأسعار'],
        negativeDrivers: [],
        factors: {
          paymentTimeliness: 95,
          deliveryTimeliness: 94,
          priceConsistency: 90,
          orderSuccessRate: 96,
          cancellationsPenalty: 95,
          disputesPenalty: 95,
          complaintsPenalty: 92,
          responseSpeed: 90,
          relationshipAgeMonths: 85,
          transactionVolumeScore: 88,
          serviceQualityStability: 91,
          priceStabilityScore: 89,
          delayCountScore: 93,
          disputeResolutionRate: 94,
          agreementFulfillmentRate: 92
        },
        historicalTimeline: [
          { period: 'الشهر الماضي', score: 89, tier: 'gold' },
          { period: 'قبل 3 أشهر', score: 86, tier: 'trusted' },
          { period: 'قبل 6 أشهر', score: 82, tier: 'trusted' },
          { period: 'قبل سنة', score: 78, tier: 'trusted' }
        ],
        isAlertActive: false,
        lastCalculatedAt: isoNow
      },
      performance: {
        overallScore: 92,
        starRating: 5,
        deliveryTimelinessScore: 94,
        executionSpeedScore: 91,
        orderSuccessRate: 97,
        canceledOrdersCount: 1,
        complaintsCount: 0,
        delayCount: 1,
        totalTransactionsVolume: 85000,
        priceStabilityScore: 90,
        repaymentSpeedScore: 88,
        agreementCommitmentScore: 95,
        trend: 'up',
        badge: 'Excellent Trader',
        bestMonth: currentMonth,
        worstMonth: '2026-02',
        primaryImpactingFactor: 'سرعة التوريد',
        historicalScores: [
          { period: 'يناير', score: 86 },
          { period: 'فبراير', score: 88 },
          { period: 'مارس', score: 90 },
          { period: 'أبريل', score: 92 }
        ],
        lastCalculatedAt: isoNow
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow,
      isArchived: false
    }
  ];

  const merchantInvoices = [
    {
      id: 'minv_1',
      invoiceNumber: 'INV-M-2026-001',
      merchantId: 'merch_1',
      merchantName: 'شركة النخبة لتوريد البطاقات الرقمية',
      type: 'purchase',
      issueDate: today,
      dueDate: '2026-12-30',
      items: [
        {
          id: 'mi_1',
          productName: 'بطاقات جوجل بلاي 100$ أمريكي',
          category: 'بطاقات رقمية',
          quantity: 10,
          unitPrice: 4800,
          totalPrice: 48000
        }
      ],
      subtotal: 48000,
      discountAmount: 0,
      taxAmount: 0,
      totalAmount: 48000,
      paidAmount: 38000,
      remainingAmount: 10000,
      status: 'partial',
      paymentMethod: 'bank_transfer',
      createdBy: 'عمار المدير العام',
      isArchived: false,
      createdAt: isoNow,
      updatedAt: isoNow
    }
  ];

  const merchantTransactions = [
    {
      id: 'mtx_1',
      merchantId: 'merch_1',
      type: 'purchase',
      amount: 48000,
      balanceBefore: 0,
      balanceAfter: -48000,
      direction: 'out',
      description: 'فاتورة توريد بطاقات رقمية INV-M-2026-001',
      referenceInvoiceId: 'minv_1',
      paymentMethod: 'bank_transfer',
      performedBy: 'عمار المدير العام',
      createdAt: isoNow
    }
  ];

  const merchantProductRules = [
    {
      id: 'mpr_1',
      merchantId: 'merch_1',
      productId: 'prod_pubg_660',
      productName: '660 شدة ببجي موبايل',
      category: 'شحن مباشر',
      standardPrice: 525,
      specialPrice: 470,
      specialDiscountPercent: 5,
      customCommission: 2,
      minOrderQuantity: 10,
      maxOrderQuantity: 500,
      isFavorite: true
    }
  ];

  const merchantReminders = [
    {
      id: 'mrem_1',
      merchantId: 'merch_1',
      merchantName: 'شركة النخبة لتوريد البطاقات الرقمية',
      title: 'سداد الدفعة المتبقية من فاتورة توريد جوجل بلاي',
      description: 'تحويل مبلغ 10,000 ج.م على الحساب البنكي المعتمد',
      type: 'payment_due',
      priority: 'high',
      dueDate: today,
      dueTime: '18:00',
      assignedTo: 'مصطفى عبد الرحمن',
      status: 'today',
      recurrence: 'none',
      createdAt: isoNow
    }
  ];

  const notifications = [
    {
      id: 'notif_1',
      title: 'متابعة مستحقة اليوم لتاجر رئيسي',
      message: 'موعد سداد الدفعة المتبقية لشركة النخبة لتوريد البطاقات الرقمية',
      type: 'warning',
      isRead: false,
      timestamp: isoNow,
      linkSection: 'merchants',
      metadata: { badgeType: 'today_followups', entityId: 'mrem_1' }
    },
    {
      id: 'notif_2',
      title: 'رصيد كاش باك منتهي الصلاحية',
      message: 'العميل محمد أحمد عبد الله لديه رصيد كاش باك تجاوز 6 أشهر',
      type: 'error',
      isRead: false,
      timestamp: isoNow,
      linkSection: 'customers',
      metadata: { badgeType: 'wallet_expired', partyType: 'customer', partyId: 'cust_1' }
    }
  ];

  const auditLogs = [
    {
      id: 'aud_1',
      action: 'create',
      entityType: 'تذكرة شحن',
      entityId: 'tkt_1',
      title: 'إنشاء وتنفيذ تذكرة JKR-2026-1001',
      details: 'تم خصم التكلفة وترحيل صافي الربح والكاش باك بنجاح',
      performedBy: 'أحمد محمود السعيد',
      performedByRole: 'employee',
      department: 'customers',
      timestamp: isoNow
    }
  ];

  const dealerWallets = [
    {
      id: 'mw_profits',
      name: 'محفظة أرباح التجار',
      type: 'profits',
      currency: 'EGP',
      balance: 3200,
      controlledBy: 'owner',
      allowWithdrawal: true,
      isSystemWallet: true,
      systemType: 'profits',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'mw_cashback',
      name: 'كاش باك التجار',
      type: 'trust',
      currency: 'EGP',
      balance: 400,
      controlledBy: 'owner',
      allowWithdrawal: false,
      isSystemWallet: true,
      systemType: 'cashback',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'mw_referrals',
      name: 'إحالات التجار',
      type: 'trust',
      currency: 'EGP',
      balance: 250,
      controlledBy: 'owner',
      allowWithdrawal: false,
      isSystemWallet: true,
      systemType: 'referrals',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    },
    {
      id: 'mw_debts',
      name: 'ديون التجار',
      type: 'trust',
      currency: 'EGP',
      balance: 1000,
      controlledBy: 'owner',
      allowWithdrawal: false,
      isSystemWallet: true,
      systemType: 'trust',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: isoNow
    }
  ];

  const sources = [
    {
      id: 'src_bulkepin',
      name: 'BulkEpin API الرئيسي',
      provider: 'bulkepin',
      endpoint: 'https://bulkepin.com/api/public/v1',
      authType: 'bearer',
      headerName: '',
      currency: 'USD',
      autoDetect: true,
      syncEnabled: true,
      intervalSeconds: 1800,
      selectedIds: null,
      pagination: { mode: 'none', parameter: 'page', sizeParameter: 'limit', pageSize: 100, start: 1, maxPages: 10, delayMs: 500 },
      mapping: { items: 'items', id: 'id', name: 'name', price: 'price', description: '', image: '', stock: '', game: '', variant: '', region: '', serviceType: '', available: '' },
      hasKey: true,
      updatedAt: isoNow
    },
    {
      id: 'src_epinby',
      name: 'EpinBy التوريد السريع',
      provider: 'epinby',
      endpoint: 'https://epinby.com/api/v1/products',
      authType: 'header',
      headerName: 'X-API-KEY',
      currency: 'USD',
      autoDetect: true,
      syncEnabled: true,
      intervalSeconds: 3600,
      selectedIds: null,
      pagination: { mode: 'none', parameter: 'page', sizeParameter: 'limit', pageSize: 100, start: 1, maxPages: 10, delayMs: 500 },
      mapping: { items: 'items', id: 'id', name: 'name', price: 'price', description: '', image: '', stock: '', game: '', variant: '', region: '', serviceType: '', available: '' },
      hasKey: true,
      updatedAt: isoNow
    }
  ];

  const sourceStatuses = [
    {
      source_id: 'src_bulkepin',
      sourceName: 'BulkEpin API الرئيسي',
      provider: 'bulkepin',
      syncEnabled: true,
      syncing: false,
      offerCount: 12,
      attempted_at: Date.now() - 60000,
      succeeded_at: Date.now() - 55000,
      error: null,
      retry_at: null,
      revision: 3
    },
    {
      source_id: 'src_epinby',
      sourceName: 'EpinBy التوريد السريع',
      provider: 'epinby',
      syncEnabled: true,
      syncing: false,
      offerCount: 8,
      attempted_at: Date.now() - 60000,
      succeeded_at: Date.now() - 55000,
      error: null,
      retry_at: null,
      revision: 2
    }
  ];

  const sourceCatalogGroups = [
    {
      id: 'grp_pubg_660',
      name: 'PUBG Mobile 660 UC Global',
      needsReview: false,
      region: 'Global',
      variant: '660 UC',
      best: {
        sourceId: 'src_bulkepin',
        externalId: 'BE-660',
        sourceName: 'BulkEpin API الرئيسي',
        name: 'PUBG Mobile 660 UC Global',
        price: 8.85,
        currency: 'USD',
        usdPrice: 8.85,
        fetchedAt: isoNow,
        eligible: true,
        reason: '',
        matchKey: 'pubg_660_global'
      },
      offers: [
        {
          sourceId: 'src_bulkepin',
          externalId: 'BE-660',
          sourceName: 'BulkEpin API الرئيسي',
          name: 'PUBG Mobile 660 UC Global',
          price: 8.85,
          currency: 'USD',
          usdPrice: 8.85,
          fetchedAt: isoNow,
          eligible: true,
          reason: '',
          matchKey: 'pubg_660_global'
        },
        {
          sourceId: 'src_epinby',
          externalId: 'EB-660',
          sourceName: 'EpinBy التوريد السريع',
          name: 'PUBG 660 UC Code',
          price: 9.05,
          currency: 'USD',
          usdPrice: 9.05,
          fetchedAt: isoNow,
          eligible: true,
          reason: '',
          matchKey: 'pubg_660_global'
        }
      ]
    }
  ];

  const tables = {
    users,
    customers,
    dealers: [
      {
        id: 'dlr_1',
        code: 'D-201',
        name: 'موزع الدلتا للشحن',
        phone: '01077889900',
        profileType: 'wholesaler',
        status: 'active',
        isFrozen: false,
        cashbackBalance: 120,
        totalCashbackEarned: 450,
        accountBalance: 2500,
        totalSpent: 42000,
        totalOrders: 24,
        createdAt: isoNow,
        updatedAt: isoNow
      }
    ],
    merchants,
    tickets,
    dealer_tickets: [],
    store_wallets: storeWallets,
    store_wallet_transactions: storeWalletTransactions,
    dealer_wallets: dealerWallets,
    dealer_wallet_transactions: [],
    deposit_bonds_fifo: [],
    safe_transactions: safeTransactions,
    dealer_safe_transactions: [
      {
        id: 'dst_1',
        type: 'cash_in',
        amount: 20000,
        balanceAfter: 20000,
        category: 'capital',
        description: 'رصيد خزينة التجار الافتتاحي',
        performedBy: 'عمار المدير العام',
        currency: 'EGP',
        createdAt: isoNow
      }
    ],
    expenses,
    dealer_expenses: [
      {
        id: 'dexp_1',
        expenseNumber: 'DEXP-01',
        title: 'مصاريف شحن ومندوب التجار',
        category: 'operations',
        amount: 400,
        currency: 'EGP',
        paidFromVault: true,
        paymentMethod: 'نقدية',
        approvedBy: 'عمار المدير العام',
        date: today,
        createdAt: isoNow,
        isArchived: false
      }
    ],
    debts,
    dealer_debts: [
      {
        id: 'ddebt_1',
        partyType: 'supplier',
        partyName: 'موزع الجملة المركزي',
        partyPhone: '01044556677',
        debtType: 'payable',
        currency: 'EGP',
        totalAmount: 5000,
        paidAmount: 1000,
        remainingAmount: 4000,
        dueDate: '2026-12-28',
        status: 'partially_paid',
        installments: [],
        createdAt: isoNow,
        isArchived: false
      }
    ],
    shift_settlements: settlements,
    dealer_settlements: [],
    daily_closures: [],
    dealer_daily_closures: [],
    employees,
    dealer_employees: [employees[0]],
    attendance,
    dealer_attendance: [attendance[0]],
    salaries,
    dealer_salaries: [salaries[0]],
    audit_logs: auditLogs,
    notifications,
    coupons,
    merchant_invoices: merchantInvoices,
    merchant_transactions: merchantTransactions,
    merchant_reminders: merchantReminders,
    merchant_product_rules: merchantProductRules,
    merchant_notes: [],
    merchant_files: [],
    customer_notes: customerNotes,
    dealer_notes: [],
    middleman_deals: [],
    middleman_accounts: [],
    middleman_notifications: [],
    middleman_followups: [],
    subscription_plans: [],
    subscriptions: [],
    subscription_payments: [],
    subscription_notifications: [],
    balance_withdrawals: balanceWithdrawals,
    dealer_balance_withdrawals: [balanceWithdrawals[0]],
    competitions: [],
    competition_participants: [],
    competition_rewards: [],
    competition_draws: [],
    marketing_campaigns: []
  };

  const kv = {
    nzm_jkr_settings: {
      companyName: 'JKR Top Up - مركز شحن الألعاب والبطاقات',
      currency: 'EGP',
      currencySymbol: 'ج.م',
      phone: '01099887766',
      address: 'المنصورة، جمهورية مصر العربية',
      taxRate: 0,
      cashbackPercentage: 1.0,
      referralBonusAmount: 10.0,
      autoArchiveDays: 365,
      enableAuditLog: true,
      vaultInitialBalance: 50000,
      systemVersion: 'v3.0 Core'
    },
    nzm_jkr_exchange_rate: {
      rateUSD_EGP: 50.0,
      fixedCostPerOrderEGP: 5.0,
      monthlyBreakEvenTargetOrders: 1500,
      updatedAt: isoNow,
      updatedBy: 'عمار المدير العام',
      rateHistory: [
        { rate: 50.0, oldRate: 49.5, timestamp: isoNow, changedBy: 'عمار المدير العام', notes: 'تحديث يومي' }
      ]
    },
    nzm_jkr_games_tree: gamesTree,
    nzm_jkr_first_shipping_game_tree: firstShippingGameTree,
    nzm_jkr_customer_module_settings: {
      defaultCurrencyDisplay: 'EGP',
      businessName: 'NZM JKR Top Up ERP',
      businessPhone: '01099887766',
      businessAddress: 'المنصورة، جمهورية مصر العربية',
      invoicePaperFormat: 'thermal_80mm',
      showLogoOnInvoice: true,
      showPhoneOnInvoice: true,
      showCashbackOnInvoice: true,
      showEmployeeOnInvoice: true,
      invoiceFooterNote: 'شكراً لتعاملك مع NZM JKR Top Up',
      costingMethod: 'FIFO',
      priceRounding: true,
      minCashbackAmountEGP: 2.0,
      defaultCashbackPercent: 1.0,
      defaultPartnerCommissionPercent: 3.0,
      defaultProfitMarginPercent: 7.0
    },
    nzm_jkr_pricing_audit_logs: [],
    nzm_jkr_referrals: [
      {
        id: 'ref_1',
        referrerId: 'cust_2',
        referrerName: 'سارة خالد العتيبي',
        referredCustomerId: 'cust_3',
        referredCustomerName: 'متجر النور للألعاب',
        totalCommissionFromReferral: 540,
        createdAt: isoNow
      }
    ],
    nzm_jkr_breakage_records: [],
    nzm_jkr_extension_records: [],
    nzm_jkr_deleted_tickets: [],
    jkr_wallets_v2: [
      {
        id: 'jkr_main_1',
        name: 'المحفظة الرئيسية USDT — JKR Central',
        type: 'MAIN',
        currency: 'USD',
        balanceEGP: 25000,
        balanceUSD: 1500,
        pointsBalance: 0,
        status: 'ACTIVE',
        alertThreshold: 100,
        isActive: true,
        department: 'customers',
        createdAt: isoNow,
        updatedAt: isoNow
      },
      {
        id: 'jkr_sub_1',
        name: 'محفظة شدات ببجي العالمية SUB',
        type: 'SUB',
        currency: 'USD',
        pointType: 'PUBG UC',
        parentWalletId: 'jkr_main_1',
        balanceEGP: 0,
        balanceUSD: 0,
        pointsBalance: 12000,
        status: 'ACTIVE',
        alertThreshold: 500,
        safetyLimit: -200,
        isActive: true,
        department: 'customers',
        createdAt: isoNow,
        updatedAt: isoNow
      }
    ],
    jkr_wallet_lots_v2: [
      {
        id: 'jlot_1',
        lotNumber: 'LOT-MAIN-01',
        walletId: 'jkr_main_1',
        sourceTransactionId: 'jtx_1',
        currencyOrPoints: 'USD',
        initialQuantity: 1500,
        remainingQuantity: 1500,
        unitCostEGP: 50,
        totalCostEGP: 75000,
        exchangeRateUsed: 50,
        purchaseDate: today,
        createdAt: isoNow
      }
    ],
    jkr_wallet_transactions_v2: [
      {
        id: 'jtx_1',
        walletId: 'jkr_main_1',
        walletName: 'المحفظة الرئيسية USDT — JKR Central',
        type: 'FUNDING',
        status: 'COMPLETED',
        amountEGP: 75000,
        amountUSD: 1500,
        pointsAmount: 0,
        balanceAfterEGP: 25000,
        balanceAfterUSD: 1500,
        description: 'تمويل دولاري افتتاحي للمحفظة الرئيسية',
        performedBy: 'عمار المدير العام',
        createdAt: isoNow
      }
    ],
    jkr_wallet_consumptions_v2: [],
    jkr_wallet_losses_v2: [],
    jkr_wallet_adjustments_v2: []
  };

  return {
    users,
    tables,
    kv,
    sources,
    sourceStatuses,
    sourceCatalogGroups
  };
}
