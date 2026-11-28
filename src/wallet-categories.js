import {WALLET_TAXONOMY_DATA} from './wallet-taxonomy-data.js';
// Stable leaf keys are stored in existing rows. Groups are presentation metadata.
const group=(key,label,items,example)=>({key,label,items,example});
export const WALLET_CATEGORY_GROUPS={
 expense:[
  group('food','餐饮饮食',[['breakfast','早餐'],['lunch','午餐'],['dinner','晚餐'],['late_meal','夜宵'],['coffee','咖啡'],['tea','奶茶饮品'],['snacks','零食饮料'],['fruit','水果'],['delivery','外卖'],['dining','餐饮']],'例如：楼下牛肉面 / 和朋友吃火锅'),
  group('daily','日用购物',[['groceries','买菜生鲜'],['vegetables','蔬菜'],['meat','肉蛋奶'],['grain','粮油调味'],['daily_goods','纸品清洁'],['digital','数码电器'],['shopping','购物']],'例如：超市买菜 / 洗衣液和纸巾'),
  group('beauty_style','服饰个护',[['clothing','服饰鞋包'],['shoes','鞋靴'],['bags','包袋配饰'],['beauty','美容个护'],['haircut','理发'],['skincare','护肤化妆'],['laundry','洗衣护理']],'例如：剪发 / 买一双运动鞋'),
  group('transport','交通出行',[['commute','公共交通'],['taxi','打车'],['bike','共享单车'],['train','火车高铁'],['flight','机票'],['fuel','加油充电'],['parking','停车过路'],['car','车辆养护'],['vehicle_purchase','购买车辆'],['transport','交通']],'例如：地铁上班 / 周末加油 / 网约车回家'),
  group('home','居家生活',[['rent','房租'],['utilities','水电燃气'],['property','物业'],['household','家居日用'],['furniture','家具家电'],['repair','家中维修'],['decoration','装修'],['housing','居住']],'例如：11月电费 / 更换水龙头'),
  group('leisure','娱乐运动',[['movies','电影演出'],['games','游戏'],['sports','运动健身'],['hobby','兴趣爱好'],['meetup','聚会活动'],['fun','娱乐']],'例如：电影票 / 羽毛球场地 / 游戏充值'),
  group('subscriptions','通讯订阅',[['phone','通讯'],['mobile_bill','手机话费'],['broadband','宽带'],['streaming','影音会员'],['software','软件与AI会员'],['cloud_storage','云盘存储'],['subscriptions','订阅会员']],'例如：GPT月费 / 手机套餐 / 视频会员'),
  group('health','医疗健康',[['medical','医疗'],['medicine','药品'],['clinic','门诊挂号'],['dental','牙科'],['checkup','体检'],['hospital','住院治疗']],'例如：感冒药 / 洗牙 / 年度体检'),
  group('learning','教育成长',[['tuition','学费课程'],['books','书籍文具'],['exam','考试报名'],['training','技能培训'],['education','教育']],'例如：买一本书 / 驾照培训 / 考试报名'),
  group('family','家庭人情',[['children','育儿'],['parents','赡养'],['gifts','礼物礼金'],['wedding_gift','婚庆礼金'],['family_gift','家人红包'],['social','人情']],'例如：给父母生活费 / 朋友生日礼物'),
  group('travel','旅行度假',[['hotel','酒店住宿'],['tickets','景点门票'],['trip_dining','旅途餐饮'],['tour','跟团旅行'],['travel','旅行']],'例如：周末酒店 / 博物馆门票'),
  group('pets','宠物生活',[['pet_food','宠物食品'],['pet_medical','宠物医疗'],['pet_care','宠物洗护'],['pet_supplies','宠物用品'],['pet','宠物']],'例如：猫粮 / 驱虫 / 宠物疫苗'),
  group('finance','金融税费',[['insurance','保险'],['mortgage','房贷利息'],['interest','贷款利息'],['fees','服务手续费'],['tax','税费']],'例如：信用卡利息 / 转账手续费（本金请记借还款）'),
  group('benefits','社保福利缴费',[['health_insurance','医保缴费'],['pension_contribution','养老保险缴费'],['housing_contribution','公积金缴存'],['annuity_contribution','企业年金缴存']],'工资已扣请选择仅累计，避免重复扣款'),
  group('misc','其他支出',[['charity','公益捐赠'],['lost','遗失损失'],['other','其他']],'例如：公益捐款 / 临时杂项'),
 ],
 income:[
  group('employment','工资薪酬',[['salary','工资'],['performance','绩效'],['bonus','奖金'],['year_bonus','年终奖'],['overtime','加班费'],['allowance','津贴补助']],'例如：11月工资 / 季度绩效 / 加班补贴'),
  group('work','副业经营',[['freelance','兼职劳务'],['business','经营收入'],['commission','佣金提成'],['content','稿费创作'],['service_income','服务报酬'],['side','副业']],'例如：设计接单 / 稿费 / 周末兼职'),
  group('asset','资产收益',[['bank_interest','存款利息'],['dividend','股息分红'],['rent_income','租金收入'],['invest','理财收益']],'例如：银行结息 / 房租到账 / 分红到账'),
  group('gifts','红包赠与',[['lucky_money','节日压岁钱'],['family_support','家人赠与'],['friend_gift','朋友红包'],['gift','红包礼物']],'例如：生日红包 / 家人转赠'),
  group('refunds','退款报销',[['shopping_refund','购物退款'],['travel_reimburse','差旅报销'],['medical_reimburse','医疗报销'],['claim','保险理赔'],['reimbursement','报销'],['refund','退款']],'例如：退货退款 / 出差交通费报销'),
  group('misc','其他收入',[['resale','闲置出售'],['cashback','返现奖励'],['prize','活动奖励'],['other','其他收入']],'例如：卖出旧手机 / 平台返现'),
 ],
};
// New leaves keep existing keys and recorded classifications unchanged.
const EXPENSE_DETAILS={
 food:[['bottled_water','瓶装饮用水'],['soft_drink','汽水饮料'],['alcohol','酒水'],['bread','面包烘焙'],['dessert','甜品蛋糕'],['nuts','坚果'],['candy','糖果巧克力'],['canteen','单位食堂'],['restaurant','下馆子聚餐']],
 daily:[['eggs','鸡蛋'],['milk','牛奶乳品'],['seafood','水产海鲜'],['rice_noodles','米面杂粮'],['cooking_oil','食用油'],['seasoning','调味品'],['tissues','纸巾湿巾'],['detergent','洗衣清洁用品'],['kitchen_goods','厨卫用品'],['storage_goods','收纳用品']],
 beauty_style:[['underwear','内衣袜子'],['sportswear','运动服饰'],['shampoo','洗发护发'],['oral_care','牙膏牙刷'],['body_care','沐浴身体护理'],['cosmetics','彩妆'],['sunscreen','防晒']],
 transport:[['subway','地铁'],['bus','公交'],['ride_hailing','网约车'],['ev_charging','电动车充电'],['car_fuel','汽车加油'],['road_toll','高速通行费'],['parking_fee','停车费'],['car_wash','洗车'],['car_service','保养维修']],
 home:[['water_bill','水费'],['electric_bill','电费'],['gas_bill','燃气费'],['heating','供暖费'],['cleaning_service','家政保洁'],['home_appliance','家用电器']],
 leisure:[['cinema','电影票'],['concert','演唱会门票'],['game_topup','游戏充值'],['gym','健身房'],['ball_court','球馆场地'],['sports_equipment','运动装备']],
 subscriptions:[['gpt_subscription','GPT会员'],['claude_subscription','Claude会员'],['ai_api','AI接口用量'],['music_subscription','音乐会员'],['video_subscription','视频会员'],['hosting','云服务器与托管'],['domain','域名']],
 health:[['prescription','处方药'],['nonprescription','非处方药'],['medical_tests','检验检查'],['vaccination','疫苗'],['medical_supplies','医疗耗材']],
 learning:[['online_course','在线课程'],['printed_books','纸质书'],['ebooks','电子书'],['stationery','办公文具']],
 travel:[['travel_hotel','旅行住宿'],['travel_local_transport','旅行当地交通'],['travel_insurance','旅行保险'],['visa','签证证件']],
 family:[['elder_support','父母生活费'],['birthday_gift','生日礼物'],['holiday_gift','节日礼金']],
 finance:[['credit_card_interest','信用卡利息'],['consumer_loan_interest','消费贷利息'],['bank_service_fee','银行服务费'],['payment_service_fee','支付平台手续费']]
};
for(const group of WALLET_CATEGORY_GROUPS.expense)if(EXPENSE_DETAILS[group.key])group.items.push(...EXPENSE_DETAILS[group.key]);

// Specific digital purchases have their own group; legacy digital/shopping rows keep their original group.
WALLET_CATEGORY_GROUPS.expense.splice(2,0,group('electronics','数码设备与配件',[['phone_device','手机'],['phone_accessories','手机配件'],['screen_protector','钢化膜/屏幕保护膜'],['phone_case','手机壳'],['phone_lanyard','手机挂绳/支架'],['charger','充电器'],['charging_cable','充电线/数据线'],['power_bank','充电宝'],['wireless_charger','无线充电器'],['earphones','耳机'],['earphone_accessories','耳机配件'],['tablet_device','平板电脑'],['tablet_accessories','平板配件/触控笔'],['computer_device','电脑/笔记本'],['monitor','显示器'],['keyboard','键盘'],['mouse','鼠标/鼠标垫'],['computer_parts','电脑配件'],['graphics_card','显卡'],['memory_ram','内存条'],['ssd','固态硬盘'],['hard_drive','机械硬盘'],['usb_storage','U盘/存储卡'],['cable_adapter','线材/转接头'],['router_network','路由器/网络设备'],['nas_device','NAS/家庭存储'],['smart_watch','智能手表/手环'],['camera','相机/镜头'],['camera_accessories','摄影配件'],['speaker','音箱/音响'],['game_console','游戏主机/手柄'],['digital_repair','数码维修/换电池'],['printer','打印机/耗材'],['tv_device','电视'],['digital_other','其他数码用品']],'例如：手机钢化膜 / 手机壳 / Type-C充电线 / NAS硬盘'));
const EXTRA_LEAVES={daily:[['disposable_goods','一次性用品'],['batteries','电池/小耗材'],['umbrella','雨伞/雨具']],home:[['light_bulb','灯泡/照明'],['bedding','床上用品'],['cookware','锅具/餐具'],['home_tools','五金工具'],['lock_key','配钥匙/门锁'],['courier','快递邮寄']],beauty_style:[['glasses','眼镜/配镜'],['contact_lens','隐形眼镜/护理液'],['razor','剃须/修眉用品'],['nail_care','美甲/手足护理']],health:[['bandage','创可贴/敷料'],['thermometer','体温计/健康设备'],['physiotherapy','康复理疗']],learning:[['printing','打印复印'],['office_supplies','办公耗材'],['exam_materials','考试教材/题库']],pets:[['pet_litter','猫砂/垫料'],['pet_toys','宠物玩具'],['pet_grooming','宠物美容']],income:[]};
for(const g of WALLET_CATEGORY_GROUPS.expense)if(EXTRA_LEAVES[g.key])g.items.push(...EXTRA_LEAVES[g.key]);

// FNV-1a keys depend on the semantic path, never array positions.
const stableKey=text=>{let h=2166136261;for(const ch of text){h^=ch.codePointAt(0);h=Math.imul(h,16777619);}return 'cat_'+(h>>>0).toString(36);};
for(const [kind,groups] of Object.entries(WALLET_CATEGORY_GROUPS)){
 const keys=new Set(groups.flatMap(g=>g.items.map(x=>x[0])));
 for(const g of groups){const used=new Set();g.subgroups=[];
  for(const row of WALLET_TAXONOMY_DATA.filter(x=>x.kind.toLowerCase()===kind&&x.group===g.key)){
   const items=[];for(const label of row.labels){let item=g.items.find(x=>x[1]===label);if(!item){const key=stableKey(kind+'/'+g.key+'/'+row.key+'/'+label);if(keys.has(key))throw Error('分类编码冲突');keys.add(key);item=[key,label];g.items.push(item);}if(!used.has(item[0])){used.add(item[0]);items.push(item);}}
   if(items.length)g.subgroups.push({key:row.key,label:row.label,items});
  }
  const legacy=g.items.filter(x=>!used.has(x[0]));if(legacy.length)g.subgroups.push({key:'common',label:'常用与历史用途',items:legacy});
 }
}
export const WALLET_EXPENSE_CATEGORIES=WALLET_CATEGORY_GROUPS.expense.flatMap(g=>g.items);
export const WALLET_INCOME_CATEGORIES=WALLET_CATEGORY_GROUPS.income.flatMap(g=>g.items);
const groupsByLeaf=new Map(Object.entries(WALLET_CATEGORY_GROUPS).flatMap(([kind,groups])=>groups.flatMap(g=>g.items.map(([key])=>[kind+':'+key,g]))));
export function walletCategoryGroup(kind,key){return groupsByLeaf.get((kind==='INCOME'?'income':'expense')+':'+key)||null;}
